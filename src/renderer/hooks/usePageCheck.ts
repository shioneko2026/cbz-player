// Compare 2 summary: the page check. Fetches both files' facts from main, then
// decodes only the pages that have no exact twin on the other side, one at a
// time, down to a 240×340 greyscale fingerprint, and lines the two files up.
// Each decoded picture is closed straight away, so this adds no lasting memory
// beyond ~80 KB of greyscale per unmatched page.
//
// A new pair (runKey) or leaving compare cancels the run in flight: every await
// is followed by a run-id check, so a slow old check can never overwrite a newer one.
// Any failure becomes the 'failed' state (shown in red in the summary) and is
// passed to onError for the session log — never swallowed.

import { useEffect, useRef, useState } from 'react';
import {
  alignPages, dhashFromGray, tileDiff, summarizeCheck, FINE_W, FINE_H,
  type CheckState, type SideFacts, type PageKey, type FineScore, type Side,
} from '../lib/compare-logic';

interface PageCheckArgs {
  active: boolean;
  leftSlot: string;
  rightSlot: string;
  leftPath: string;
  rightPath: string;
  runKey: string;
  onError: (msg: string) => void;
}

interface PageCheckResult { state: CheckState; left: SideFacts | null; right: SideFacts | null }

/** Electron wraps errors from main as "Error invoking remote method 'x': Error: msg". Keep the msg. */
function cleanMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');
}

/** A page the renderer couldn't decode. Side/page stay data so the summary can mirror them on swap. */
class PageReadError extends Error {
  constructor(readonly side: Side, readonly page: number) { super(`${side} page ${page} couldn't be read`); }
}

const baseName = (p: string) => p.split(/[\\/]/).pop() ?? p;

function toGray(rgba: Uint8ClampedArray): Uint8Array {
  const n = FINE_W * FINE_H;
  const lum = new Float32Array(n);
  for (let i = 0; i < n; i++) lum[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
  // 3×3 box blur, so re-compression noise doesn't read as a change.
  const out = new Uint8Array(n);
  for (let y = 0; y < FINE_H; y++) for (let x = 0; x < FINE_W; x++) {
    let sum = 0, count = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const yy = y + dy, xx = x + dx;
      if (yy < 0 || yy >= FINE_H || xx < 0 || xx >= FINE_W) continue;
      sum += lum[yy * FINE_W + xx]; count++;
    }
    out[y * FINE_W + x] = Math.round(sum / count);
  }
  return out;
}

export function usePageCheck(args: PageCheckArgs): PageCheckResult {
  const { active, leftSlot, rightSlot, leftPath, rightPath, runKey } = args;
  const [state, setState] = useState<CheckState>({ status: 'checking' });
  const [left, setLeft] = useState<SideFacts | null>(null);
  const [right, setRight] = useState<SideFacts | null>(null);
  const runRef = useRef(0);
  const onErrorRef = useRef(args.onError);
  onErrorRef.current = args.onError;

  useEffect(() => {
    const run = ++runRef.current;
    const stale = () => run !== runRef.current;
    setState({ status: 'checking' });
    setLeft(null);
    setRight(null);
    const api = window.electronAPI;
    if (!active || !api) return () => { runRef.current++; };

    (async () => {
      let canvas: OffscreenCanvas | null = null;
      const grayOf = async (side: Side, index: number): Promise<Uint8Array> => {
        const bytes = await api.getComparePageBytes(side === 'left' ? leftSlot : rightSlot, index);
        if (stale()) throw new Error('stale');
        let bitmap: ImageBitmap;
        try {
          bitmap = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>]), { resizeWidth: FINE_W, resizeHeight: FINE_H, resizeQuality: 'medium' });
        } catch {
          throw new PageReadError(side, index + 1);
        }
        try {
          canvas ??= new OffscreenCanvas(FINE_W, FINE_H);
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          if (!ctx) throw new Error('no drawing surface for the page check');
          ctx.clearRect(0, 0, FINE_W, FINE_H);
          ctx.drawImage(bitmap, 0, 0, FINE_W, FINE_H);
          return toGray(ctx.getImageData(0, 0, FINE_W, FINE_H).data);
        } finally {
          bitmap.close();
        }
      };

      try {
        const L = await api.getCompareFacts(leftSlot, leftPath);
        if (stale()) return;
        const R = await api.getCompareFacts(rightSlot, rightPath);
        if (stale()) return;
        setLeft(L);
        setRight(R);

        // Exact twins need no decoding; only unmatched pages get a fingerprint.
        const grays = new Map<string, Uint8Array>();
        const keysFor = async (side: Side, facts: SideFacts, other: Set<string>): Promise<PageKey[]> => {
          const keys: PageKey[] = [];
          for (let i = 0; i < facts.pageCount; i++) {
            if (other.has(facts.hashes[i])) { keys.push({ hash: facts.hashes[i], dhash: null }); continue; }
            const gray = await grayOf(side, i);
            if (stale()) throw new Error('stale');
            grays.set(`${side}:${i}`, gray);
            keys.push({ hash: facts.hashes[i], dhash: dhashFromGray(gray, FINE_W, FINE_H) });
          }
          return keys;
        };
        const leftKeys = await keysFor('left', L, new Set(R.hashes));
        const rightKeys = await keysFor('right', R, new Set(L.hashes));

        const rows = alignPages(leftKeys, rightKeys);
        const fine = new Map<number, FineScore>();
        for (let idx = 0; idx < rows.length; idx++) {
          const row = rows[idx];
          if (row.left === null || row.right === null || row.identical) continue;
          const a = grays.get(`left:${row.left}`) ?? await grayOf('left', row.left);
          const b = grays.get(`right:${row.right}`) ?? await grayOf('right', row.right);
          if (stale()) return;
          fine.set(idx, tileDiff(a, b));
        }
        if (stale()) return;
        setState({ status: 'done', result: summarizeCheck(rows, fine), rows });
      } catch (err) {
        if (stale()) return;
        if (err instanceof PageReadError) {
          // The log names the FILE, not a side: the side changes meaning after a swap.
          setState({ status: 'failed', reason: "couldn't be read", side: err.side, page: err.page });
          onErrorRef.current(`page ${err.page} of "${baseName(err.side === 'left' ? leftPath : rightPath)}" couldn't be read`);
          return;
        }
        const reason = cleanMessage(err);
        setState({ status: 'failed', reason });
        onErrorRef.current(reason);
      }
    })();

    return () => { runRef.current++; };
    // runKey covers leftPath/rightPath: a new pair restarts the check, a swap does not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, runKey, leftSlot, rightSlot]);

  return { state, left, right };
}
