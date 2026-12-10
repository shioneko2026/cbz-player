// Compare 2 summary — pure rules and page-alignment logic.
// No imports and erasable TypeScript only, so `node --experimental-strip-types --test`
// can run compare-logic.test.ts directly. Design: vault "Compare Summary Spec.md".

export type Side = 'left' | 'right';
export interface PageInfo { format: string; width: number; height: number }
export interface SideFacts { pageCount: number; hashes: string[]; pages: (PageInfo | null)[]; packedMs: number | null; sizeBytes: number; name: string }
export interface PageKey { hash: string; dhash: bigint | null }
export interface AlignedRow { left: number | null; right: number | null; identical: boolean }
export interface FineScore { maxTile: number; meanTile: number }
export interface CheckResult {
  kind: 'identical' | 'differs' | 'edition';
  identicalCount: number;
  changed: AlignedRow[];
  onlyLeft: number[]; onlyRight: number[];
}
// A failure about one page carries side + page (1-based) as data, so a swap can flip the side.
export type CheckState = { status: 'checking' } | { status: 'failed'; reason: string; side?: Side; page?: number } | { status: 'done'; result: CheckResult; rows: AlignedRow[] };
export interface LinePart { text: string; jump?: { left: number | null; right: number | null } }
export interface KeepDecision { keep: Side | null; reason: string }
export interface Difference { kind: 'changed' | 'onlyLeft' | 'onlyRight'; left: number; right: number }

// ---------- tuning (spec §6; re-checked in Task 6) ----------
export const DHASH_MATCH_BITS = 12;     // fingerprints this close = same picture
export const CHANGED_MAX_TILE = 3;      // a 20 px tile differing more than this = page changed.
                                        // Measured 2026-12-10: re-saved identical pages ≤ 1.0; a one-word caption fix 4.5;
                                        // decensored pages mostly 5.8–24 (the old value 10 missed about half of them).
export const HEAVY_MEAN_TILE = 8;       // whole page differing more than this = heavy change
export const EDITION_SHARE = 0.8;       // this share of paired pages heavy = different edition
export const SHARPER_PERCENT = 10;      // long edge must be this much bigger to count as sharper
export const MAX_REFERENCES = 6;        // page links shown in the summary line before "+N more"
export const FINE_W = 240, FINE_H = 340, TILE = 20;

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const otherSide = (s: Side): Side => (s === 'left' ? 'right' : 'left');

// ---------- small rules ----------
export function pageAllowance(longerCount: number): number {
  if (longerCount < 30) return 1;
  if (longerCount <= 180) return 2;
  return 3;
}

function tagGroups(name: string): string[] {
  return Array.from(name.matchAll(/\[([^\]]*)\]|\(([^)]*)\)/g), m => (m[1] ?? m[2] ?? '').trim());
}

export function parseTags(name: string): { decensored: boolean; english: boolean; mtl: boolean } {
  const groups = tagGroups(name);
  const any = (re: RegExp) => groups.some(g => re.test(g));
  const mtl = any(/\bmtl\b|\bmachine[\s-]*translat/i);
  return {
    decensored: any(/\b(de|un)censored\b/i),
    english: !mtl && any(/\b(english|eng)\b/i),
    mtl,
  };
}

export function nameDiff(a: string, b: string): { left: { text: string; differs: boolean }[]; right: { text: string; differs: boolean }[] } {
  // The file extension is its own token, so "Title.cbz" and "Title [English].cbz" share "Title".
  const tokenize = (s: string) => {
    const ext = s.match(/\.[A-Za-z0-9]{1,5}$/)?.[0] ?? '';
    const body = ext ? s.slice(0, -ext.length) : s;
    const tokens = body.match(/\[[^\]]*\]|\([^)]*\)|\s+|[^\s[\]()]+|[[\]()]/g) ?? [];
    return ext ? [...tokens, ext] : tokens;
  };
  const mark = (mine: string[], theirs: string[]) => {
    const pool = new Map<string, number>();
    for (const t of theirs) if (t.trim()) pool.set(t.toLowerCase(), (pool.get(t.toLowerCase()) ?? 0) + 1);
    return mine.map(text => {
      if (!text.trim()) return { text, differs: false };
      const k = text.toLowerCase(), left = pool.get(k) ?? 0;
      if (left > 0) { pool.set(k, left - 1); return { text, differs: false }; }
      return { text, differs: true };
    });
  };
  const ta = tokenize(a), tb = tokenize(b);
  return { left: mark(ta, tb), right: mark(tb, ta) };
}

// ---------- page fingerprints ----------
export function dhashFromGray(gray: Uint8Array, w: number, h: number): bigint {
  const COLS = 9, ROWS = 8;
  const cell: number[] = [];
  for (let r = 0; r < ROWS; r++) {
    const y0 = Math.floor((r * h) / ROWS), y1 = Math.max(y0 + 1, Math.floor(((r + 1) * h) / ROWS));
    for (let c = 0; c < COLS; c++) {
      const x0 = Math.floor((c * w) / COLS), x1 = Math.max(x0 + 1, Math.floor(((c + 1) * w) / COLS));
      let sum = 0, n = 0;
      for (let y = y0; y < y1 && y < h; y++) for (let x = x0; x < x1 && x < w; x++) { sum += gray[y * w + x]; n++; }
      cell.push(n ? sum / n : 0);
    }
  }
  let bits = 0n;
  for (let r = 0; r < ROWS; r++) for (let c = 0; c < 8; c++) {
    if (cell[r * COLS + c] > cell[r * COLS + c + 1]) bits |= 1n << BigInt(r * 8 + c);
  }
  return bits;
}

export function hamming(a: bigint, b: bigint): number {
  let x = a ^ b, n = 0;
  while (x > 0n) { n += Number(x & 1n); x >>= 1n; }
  return n;
}

export function tileDiff(a: Uint8Array, b: Uint8Array): FineScore {
  const cols = FINE_W / TILE, rows = Math.floor(FINE_H / TILE);
  let max = 0, total = 0;
  for (let ty = 0; ty < rows; ty++) for (let tx = 0; tx < cols; tx++) {
    let sum = 0;
    for (let y = ty * TILE; y < (ty + 1) * TILE; y++) for (let x = tx * TILE; x < (tx + 1) * TILE; x++) {
      const i = y * FINE_W + x;
      sum += Math.abs(a[i] - b[i]);
    }
    const mean = sum / (TILE * TILE);
    if (mean > max) max = mean;
    total += mean;
  }
  return { maxTile: max, meanTile: total / (cols * rows) };
}

// ---------- alignment ----------
export function alignPages(left: PageKey[], right: PageKey[]): AlignedRow[] {
  const n = left.length, m = right.length;
  const same = (i: number, j: number) => {
    const a = left[i], b = right[j];
    if (a.hash === b.hash) return true;
    return a.dhash !== null && b.dhash !== null && hamming(a.dhash, b.dhash) <= DHASH_MATCH_BITS;
  };
  // Longest common sequence table, filled from the end so the walk below goes forward.
  const dp: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    dp[i][j] = same(i, j) ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  }
  const raw: AlignedRow[] = [];
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && same(i, j) && dp[i][j] === dp[i + 1][j + 1] + 1) {
      raw.push({ left: i, right: j, identical: left[i].hash === right[j].hash }); i++; j++;
    } else if (j >= m || (i < n && dp[i + 1][j] >= dp[i][j + 1])) {
      raw.push({ left: i, right: null, identical: false }); i++;
    } else {
      raw.push({ left: null, right: j, identical: false }); j++;
    }
  }
  // Post-pass: lone left and lone right pages in the same gap are one changed page
  // (a colorized or redrawn page whose fingerprint moved too far to match).
  const out: AlignedRow[] = [];
  let k = 0;
  while (k < raw.length) {
    if (raw[k].left !== null && raw[k].right !== null) { out.push(raw[k]); k++; continue; }
    const lefts: number[] = [], rights: number[] = [];
    while (k < raw.length && (raw[k].left === null || raw[k].right === null)) {
      if (raw[k].right === null) lefts.push(raw[k].left as number); else rights.push(raw[k].right as number);
      k++;
    }
    const pairs = Math.min(lefts.length, rights.length);
    for (let p = 0; p < pairs; p++) out.push({ left: lefts[p], right: rights[p], identical: false });
    for (const l of lefts.slice(pairs)) out.push({ left: l, right: null, identical: false });
    for (const r of rights.slice(pairs)) out.push({ left: null, right: r, identical: false });
  }
  return out;
}

export function summarizeCheck(rows: AlignedRow[], fine: Map<number, FineScore>): CheckResult {
  let identicalCount = 0, paired = 0, heavy = 0;
  const changed: AlignedRow[] = [], onlyLeft: number[] = [], onlyRight: number[] = [];
  rows.forEach((row, idx) => {
    if (row.right === null && row.left !== null) { onlyLeft.push(row.left); return; }
    if (row.left === null && row.right !== null) { onlyRight.push(row.right); return; }
    paired++;
    if (row.identical) { identicalCount++; return; }
    const score = fine.get(idx);
    if (score && score.meanTile > HEAVY_MEAN_TILE) heavy++;
    // No score means the page could not be compared: count it as changed, never as the same.
    if (!score || score.maxTile > CHANGED_MAX_TILE) changed.push(row); else identicalCount++;
  });
  let kind: CheckResult['kind'] = 'differs';
  if (paired > 0 && heavy / paired >= EDITION_SHARE) kind = 'edition';
  else if (changed.length === 0 && onlyLeft.length === 0 && onlyRight.length === 0) kind = 'identical';
  return { kind, identicalCount, changed, onlyLeft, onlyRight };
}

// ---------- differences (stepper) ----------
function nearestOther(rows: AlignedRow[], pos: number, want: Side): number {
  for (let d = 1; d < rows.length; d++) {
    const before = rows[pos - d], after = rows[pos + d];
    if (before && before[want] !== null) return before[want] as number;
    if (after && after[want] !== null) return after[want] as number;
  }
  return 0; // the other file has no pages at all
}

export function listDifferences(state: CheckState, _leftCount: number, _rightCount: number): Difference[] {
  if (state.status !== 'done' || state.result.kind === 'edition') return [];
  const changedKeys = new Set(state.result.changed.map(r => `${r.left}:${r.right}`));
  const out: Difference[] = [];
  state.rows.forEach((row, pos) => {
    if (row.left !== null && row.right !== null) {
      if (changedKeys.has(`${row.left}:${row.right}`)) out.push({ kind: 'changed', left: row.left, right: row.right });
    } else if (row.left !== null) {
      out.push({ kind: 'onlyLeft', left: row.left, right: nearestOther(state.rows, pos, 'right') });
    } else if (row.right !== null) {
      out.push({ kind: 'onlyRight', left: nearestOther(state.rows, pos, 'left'), right: row.right });
    }
  });
  return out;
}

export function differenceAt(diffs: Difference[], leftPage: number, rightPage: number): number | null {
  const i = diffs.findIndex(d =>
    d.kind === 'changed' ? d.left === leftPage && d.right === rightPage
      : d.kind === 'onlyLeft' ? d.left === leftPage
        : d.right === rightPage);
  return i < 0 ? null : i;
}

export function stepLabel(diffs: Difference[], current: number | null): string {
  if (diffs.length === 0) return '';
  if (current === null) return plural(diffs.length, 'difference', 'differences');
  return `difference ${current + 1} of ${diffs.length}`;
}

// ---------- summary line ----------
export function summaryLine(state: CheckState, leftCount: number, rightCount: number): LinePart[] {
  if (state.status === 'checking') return [{ text: 'Checking pages…' }];
  if (state.status === 'failed') {
    const where = state.side && state.page ? `${state.side} page ${state.page} ` : '';
    return [{ text: `Couldn't check pages: ${where}${state.reason}` }];
  }
  const { result, rows } = state;
  if (result.kind === 'edition') return [{ text: 'Every page differs a lot — likely a different edition (e.g. colorized)' }];
  if (result.kind === 'identical') {
    const exact = rows.every(r => r.identical);
    return [{ text: `All ${result.identicalCount} pages ${exact ? 'identical' : 'look the same'} — only the names differ` }];
  }

  const diffs = listDifferences(state, leftCount, rightCount);
  const jumpFor = (pred: (d: Difference) => boolean) => {
    const d = diffs.find(pred);
    return d ? { left: d.left, right: d.right } : undefined;
  };
  let shown = 0, hidden = 0;
  const take = () => (shown < MAX_REFERENCES ? (shown++, true) : (hidden++, false));
  const parts: LinePart[] = [{ text: result.identicalCount === 0 ? 'No pages identical' : `${plural(result.identicalCount, 'page', 'pages')} identical` }];

  // Changed pages, grouped into runs of consecutive pairs, numbered by the left file.
  const runs: AlignedRow[][] = [];
  for (const row of result.changed) {
    const last = runs[runs.length - 1]?.slice(-1)[0];
    if (last && row.left === (last.left as number) + 1 && row.right === (last.right as number) + 1) runs[runs.length - 1].push(row);
    else runs.push([row]);
  }
  const runParts: LinePart[] = [];
  for (const run of runs) {
    if (!take()) continue;
    const a = (run[0].left as number) + 1, b = (run[run.length - 1].left as number) + 1;
    if (runParts.length) runParts.push({ text: ', ' });
    runParts.push({ text: a === b ? `${a}` : `${a}–${b}`, jump: { left: run[0].left, right: run[0].right } });
  }
  if (runParts.length) {
    const many = runs.length > 1 || runs[0].length > 1;
    parts.push({ text: many ? ' · pages ' : ' · page ' }, ...runParts, { text: many ? ' differ' : ' differs' });
  }

  // Extra pages, per side, numbered by their own file.
  const extras = (side: Side, pages: number[], count: number) => {
    if (pages.length === 0) return;
    const kind = side === 'left' ? 'onlyLeft' : 'onlyRight';
    const sorted = [...pages].sort((x, y) => x - y);
    const atStart = sorted.every((p, i) => p === i);
    const atEnd = sorted.every((p, i) => p === count - sorted.length + i);
    const label = plural(sorted.length, 'extra page', 'extra pages');
    if (atStart || atEnd) {
      if (!take()) return;
      parts.push({ text: ` · ${side} has ` },
        { text: `${label} at the ${atStart ? 'start' : 'end'}`, jump: jumpFor(d => d.kind === kind && d[side] === sorted[0]) });
      return;
    }
    const list: LinePart[] = [];
    for (const p of sorted) {
      if (!take()) continue;
      if (list.length) list.push({ text: ', ' });
      list.push({ text: `${p + 1}`, jump: jumpFor(d => d.kind === kind && d[side] === p) });
    }
    if (list.length) parts.push({ text: ` · ${side} has ${label}: ` }, ...list);
  };
  extras('left', result.onlyLeft, leftCount);
  extras('right', result.onlyRight, rightCount);

  if (hidden > 0) parts.push({ text: ` · +${hidden} more` });
  return parts;
}

// ---------- which file to keep (spec §5.1) ----------
export function typicalPage(pages: (PageInfo | null)[]): PageInfo | null {
  const sizes = new Map<string, { n: number; w: number; h: number }>();
  const formats = new Map<string, number>();
  for (const p of pages) {
    if (!p) continue;
    const k = `${p.width}x${p.height}`;
    const s = sizes.get(k) ?? { n: 0, w: p.width, h: p.height };
    s.n++; sizes.set(k, s);
    formats.set(p.format, (formats.get(p.format) ?? 0) + 1);
  }
  if (sizes.size === 0) return null;
  const size = [...sizes.values()].reduce((a, b) => (b.n > a.n ? b : a));
  const format = [...formats.entries()].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
  return { format, width: size.w, height: size.h };
}

export function decideKeep(state: CheckState, left: SideFacts, right: SideFacts): KeepDecision {
  if (state.status === 'checking') return { keep: null, reason: 'checking pages…' };
  if (state.status === 'failed') return { keep: null, reason: "couldn't check pages" };
  if (state.result.kind === 'identical') return { keep: null, reason: 'same content — your pick' };
  if (state.result.kind === 'edition') return { keep: null, reason: 'different edition — your call' };

  const facts = { left, right };
  const tags = { left: parseTags(left.name), right: parseTags(right.name) };
  const keep = (side: Side, why: string): KeepDecision => ({ keep: side, reason: `keep ${side}: ${why}` });

  if (tags.left.decensored !== tags.right.decensored) return keep(tags.left.decensored ? 'left' : 'right', 'decensored');

  for (const side of ['left', 'right'] as Side[]) {
    const other = otherSide(side);
    if (tags[side].english && tags[other].mtl) {
      const allowance = pageAllowance(Math.max(left.pageCount, right.pageCount));
      if (facts[other].pageCount - facts[side].pageCount > allowance) return keep(other, 'more pages');
      return keep(side, 'English, not MTL');
    }
  }

  if (tags.left.english !== tags.right.english) return keep(tags.left.english ? 'left' : 'right', 'English');

  const lp = typicalPage(left.pages), rp = typicalPage(right.pages);
  if (lp && rp) {
    const le = Math.max(lp.width, lp.height), re = Math.max(rp.width, rp.height);
    if (le * 100 >= re * (100 + SHARPER_PERCENT)) return keep('left', 'sharper');
    if (re * 100 >= le * (100 + SHARPER_PERCENT)) return keep('right', 'sharper');
  }
  return { keep: null, reason: 'nothing decides — your call' };
}

// ---------- dates ----------
const EARLIEST_PLAUSIBLE = Date.UTC(1990, 0, 1);

export function packedFromDates(ms: (number | null)[]): number | null {
  let best: number | null = null;
  for (const t of ms) if (t !== null && Number.isFinite(t) && t >= EARLIEST_PLAUSIBLE && (best === null || t > best)) best = t;
  return best;
}

export function formatLocalDate(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// ---------- which pair is on screen ----------

/**
 * Keys are "leftPath\nrightPath". loadedKey is the pair whose pages are unpacked and shown
 * ('' while unpacking). 'different' means the selected pair changed without the screen
 * following — Delete must then refuse, or it would remove a file that isn't shown.
 */
export function pairOnScreen(loadedKey: string, selectedKey: string): 'unpacking' | 'same' | 'different' {
  if (loadedKey === '') return 'unpacking';
  return loadedKey === selectedKey ? 'same' : 'different';
}

// ---------- swap ----------
export function mirrorState(state: CheckState): CheckState {
  if (state.status === 'failed') return state.side ? { ...state, side: state.side === 'left' ? 'right' : 'left' } : state;
  if (state.status !== 'done') return state;
  const flip = (r: AlignedRow): AlignedRow => ({ left: r.right, right: r.left, identical: r.identical });
  const { result } = state;
  return {
    status: 'done',
    rows: state.rows.map(flip),
    result: { ...result, changed: result.changed.map(flip), onlyLeft: result.onlyRight, onlyRight: result.onlyLeft },
  };
}
