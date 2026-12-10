// Compare 2 summary: per-file facts gathered in the main process from an extracted
// compare slot. Exact page fingerprints (sha1), page sizes from file headers, the
// "packed" date (newest modified date among the pages inside the archive), file size.
// Pages are read one at a time and nothing is kept, so this adds no lasting memory.

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { getSlotSources, getSlotModified, type ImageSource } from './cbz-extractor';
import { readImageHeader, type PageInfo } from './image-header';

// Same shape as SideFacts in src/renderer/lib/compare-logic.ts (main can't import renderer code).
export interface SideFacts {
  pageCount: number;
  hashes: string[];
  pages: (PageInfo | null)[];
  packedMs: number | null;
  sizeBytes: number;
  name: string;
}

const EARLIEST_PLAUSIBLE = Date.UTC(1990, 0, 1);

export async function readSourceBytes(src: ImageSource): Promise<Buffer> {
  return 'memory' in src ? src.memory : fs.promises.readFile(src.disk);
}

export async function computeSideFacts(slot: string, filePath: string): Promise<SideFacts> {
  const sources = getSlotSources(slot);
  if (!sources) throw new Error(`No compare slot ${slot}`);

  const hashes: string[] = [];
  const pages: (PageInfo | null)[] = [];
  for (const src of sources) {
    const buf = await readSourceBytes(src);
    hashes.push(crypto.createHash('sha1').update(buf).digest('hex'));
    pages.push(readImageHeader(buf));
  }

  let packedMs: number | null = null;
  for (const d of getSlotModified(slot) ?? []) {
    const t = d ? d.getTime() : NaN;
    if (Number.isFinite(t) && t >= EARLIEST_PLAUSIBLE && (packedMs === null || t > packedMs)) packedMs = t;
  }

  const stat = await fs.promises.stat(path.toNamespacedPath(filePath));
  return { pageCount: sources.length, hashes, pages, packedMs, sizeBytes: stat.size, name: path.basename(filePath) };
}

/** One page's raw file bytes, for the renderer's page check. Throws a clear error for a bad slot or index. */
export async function getComparePageBytes(slot: string, index: number): Promise<Uint8Array> {
  const sources = getSlotSources(slot);
  if (!sources) throw new Error(`No compare slot ${slot}`);
  if (!Number.isInteger(index) || index < 0 || index >= sources.length) {
    throw new Error(`Page ${index} is out of range for ${slot} (${sources.length} pages)`);
  }
  return new Uint8Array(await readSourceBytes(sources[index]));
}
