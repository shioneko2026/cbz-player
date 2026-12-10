// Run: node --experimental-strip-types --test src/renderer/lib/compare-logic.test.ts
// Node's built-in test runner — no packages. Excluded from both tsconfigs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  pageAllowance, parseTags, nameDiff, dhashFromGray, hamming, tileDiff, alignPages,
  summarizeCheck, summaryLine, decideKeep, typicalPage, packedFromDates, formatLocalDate,
  mirrorState, listDifferences, differenceAt, stepLabel, pairOnScreen,
} from './compare-logic.ts';
import type { AlignedRow, CheckState, FineScore, PageKey, SideFacts, CheckResult } from './compare-logic.ts';

// ---------- helpers ----------
const W = 240, H = 340;
const flat = (v: number) => new Uint8Array(W * H).fill(v);
const key = (hash: string, dhash: bigint | null = null): PageKey => ({ hash, dhash });
const lineText = (parts: { text: string }[]) => parts.map(p => p.text).join('');
const done = (result: CheckResult, rows: AlignedRow[]): CheckState => ({ status: 'done', result, rows });
const facts = (name: string, pageCount: number, w = 1280, h = 1810): SideFacts => ({
  pageCount, hashes: [], name, sizeBytes: 1, packedMs: null,
  pages: Array.from({ length: pageCount }, () => ({ format: 'JPG', width: w, height: h })),
});
const differsState = (): CheckState => done(
  { kind: 'differs', identicalCount: 9, changed: [{ left: 3, right: 3, identical: false }], onlyLeft: [], onlyRight: [] },
  Array.from({ length: 10 }, (_, i) => ({ left: i, right: i, identical: i !== 3 })),
);

// ---------- pageAllowance ----------
test('pageAllowance follows the 1 / 2 / 3 page bands', () => {
  assert.equal(pageAllowance(29), 1);
  assert.equal(pageAllowance(30), 2);
  assert.equal(pageAllowance(180), 2);
  assert.equal(pageAllowance(181), 3);
});

// ---------- parseTags ----------
test('parseTags reads decensored, english and MTL tags', () => {
  assert.deepEqual(parseTags('[X] T [English] [Decensored]'), { decensored: true, english: true, mtl: false });
  assert.deepEqual(parseTags('[Uncensored] [eng]'), { decensored: true, english: true, mtl: false });
  assert.deepEqual(parseTags('T [English MTL]'), { decensored: false, english: false, mtl: true });
  assert.deepEqual(parseTags('T [Machine Translation]'), { decensored: false, english: false, mtl: true });
  assert.deepEqual(parseTags('T'), { decensored: false, english: false, mtl: false });
});

// ---------- nameDiff ----------
test('nameDiff highlights only parts the other name lacks', () => {
  const d = nameDiff('A [English] [Decensored].cbz', 'A [English].cbz');
  assert.deepEqual(d.left.filter(s => s.differs).map(s => s.text), ['[Decensored]']);
  assert.deepEqual(d.right.filter(s => s.differs).map(s => s.text), []);
  assert.equal(d.left.map(s => s.text).join(''), 'A [English] [Decensored].cbz');
});

test('nameDiff keeps the file extension apart from the last word', () => {
  const d = nameDiff('[C (A)] Some Title [English] [Group Scans].cbz', '[C (A)] Some Title.cbz');
  assert.deepEqual(d.left.filter(s => s.differs).map(s => s.text), ['[English]', '[Group Scans]']);
  assert.deepEqual(d.right.filter(s => s.differs).map(s => s.text), []);
  assert.equal(d.right.map(s => s.text).join(''), '[C (A)] Some Title.cbz');
});

test('nameDiff ignores tag order', () => {
  const d = nameDiff('T [Digital] [English]', 'T [English] [Digital]');
  assert.equal(d.left.some(s => s.differs) || d.right.some(s => s.differs), false);
});

// ---------- hashing ----------
test('hamming counts differing bits', () => {
  assert.equal(hamming(0b1011n, 0b0001n), 2);
});

test('dhashFromGray is 0 for a brightening gradient and all ones mirrored', () => {
  const w = 18, h = 16;
  const up = new Uint8Array(w * h), down = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { up[y * w + x] = x * 10; down[y * w + x] = 250 - x * 10; }
  assert.equal(dhashFromGray(up, w, h), 0n);
  assert.equal(dhashFromGray(down, w, h), (1n << 64n) - 1n);
});

// ---------- tileDiff ----------
test('tileDiff is zero for identical pages', () => {
  assert.deepEqual(tileDiff(flat(50), flat(50)), { maxTile: 0, meanTile: 0 });
});

test('tileDiff reports one changed tile as max and averaged mean', () => {
  const a = flat(50), b = flat(50);
  for (let y = 0; y < 20; y++) for (let x = 0; x < 20; x++) b[y * W + x] = 150;
  const r = tileDiff(a, b);
  assert.equal(r.maxTile, 100);
  assert.equal(r.meanTile, 100 / 204);
});

// ---------- alignPages ----------
test('alignPages marks identical hashes as identical rows', () => {
  const rows = alignPages([key('a'), key('b')], [key('a'), key('b')]);
  assert.deepEqual(rows, [{ left: 0, right: 0, identical: true }, { left: 1, right: 1, identical: true }]);
});

test('alignPages finds an extra first page on the right', () => {
  const rows = alignPages([key('a'), key('b')], [key('x'), key('a'), key('b')]);
  assert.deepEqual(rows[0], { left: null, right: 0, identical: false });
  assert.equal(rows.length, 3);
});

test('alignPages handles repeated pages without crosswise pairs', () => {
  const rows = alignPages([key('a'), key('b'), key('b'), key('c')], [key('a'), key('b'), key('c')]);
  assert.equal(rows.filter(r => r.right === null).length, 1);
  assert.equal(rows.filter(r => r.left === null).length, 0);
  const matched = rows.filter(r => r.left !== null && r.right !== null);
  for (let i = 1; i < matched.length; i++) {
    assert.ok(matched[i].left! > matched[i - 1].left! && matched[i].right! > matched[i - 1].right!);
  }
});

test('alignPages pairs visually close pages that differ in bytes', () => {
  const rows = alignPages([key('a', 0b1111n)], [key('z', 0b1110n)]);
  assert.deepEqual(rows, [{ left: 0, right: 0, identical: false }]);
});

test('alignPages merges a lone left and lone right in the same gap (colorized)', () => {
  const far = (1n << 40n) - 1n; // 40 bits apart from 0n
  const rows = alignPages([key('a'), key('L', 0n), key('c')], [key('a'), key('R', far), key('c')]);
  assert.deepEqual(rows, [
    { left: 0, right: 0, identical: true },
    { left: 1, right: 1, identical: false },
    { left: 2, right: 2, identical: true },
  ]);
});

// ---------- summarizeCheck ----------
test('summarizeCheck: all identical rows → identical', () => {
  const rows = [{ left: 0, right: 0, identical: true }, { left: 1, right: 1, identical: true }];
  assert.equal(summarizeCheck(rows, new Map()).kind, 'identical');
});

test('summarizeCheck: one pair over the change threshold → differs', () => {
  const rows: AlignedRow[] = Array.from({ length: 5 }, (_, i) => ({ left: i, right: i, identical: i !== 2 }));
  const r = summarizeCheck(rows, new Map([[2, { maxTile: 12, meanTile: 0.5 }]]));
  assert.equal(r.kind, 'differs');
  assert.equal(r.changed.length, 1);
  assert.equal(r.identicalCount, 4);
});

test('summarizeCheck: re-saved pages under the threshold still count as the same', () => {
  const rows: AlignedRow[] = [{ left: 0, right: 0, identical: false }, { left: 1, right: 1, identical: true }];
  const r = summarizeCheck(rows, new Map([[0, { maxTile: 0.9, meanTile: 0.3 }]]));
  assert.equal(r.kind, 'identical');
  assert.equal(r.identicalCount, 2);
});

test('summarizeCheck: a one-word caption fix (max tile 4.5, seen on a real pair) counts as changed', () => {
  const rows: AlignedRow[] = [{ left: 0, right: 0, identical: false }, { left: 1, right: 1, identical: true }];
  const r = summarizeCheck(rows, new Map([[0, { maxTile: 4.5, meanTile: 0.1 }]]));
  assert.equal(r.kind, 'differs');
  assert.equal(r.changed.length, 1);
});

test('summarizeCheck: heavy change on most pages → edition', () => {
  const rows: AlignedRow[] = Array.from({ length: 10 }, (_, i) => ({ left: i, right: i, identical: false }));
  const fine = new Map<number, FineScore>(rows.map((_, i) => [i, { maxTile: 80, meanTile: i < 9 ? 9 : 2 }]));
  assert.equal(summarizeCheck(rows, fine).kind, 'edition');
});

test('summarizeCheck: two heavy pages out of many is not an edition', () => {
  const rows: AlignedRow[] = Array.from({ length: 10 }, (_, i) => ({ left: i, right: i, identical: i > 1 }));
  const fine = new Map<number, FineScore>([[0, { maxTile: 90, meanTile: 20 }], [1, { maxTile: 90, meanTile: 20 }]]);
  assert.equal(summarizeCheck(rows, fine).kind, 'differs');
});

// ---------- summaryLine ----------
test('summaryLine: checking', () => {
  assert.equal(lineText(summaryLine({ status: 'checking' }, 10, 10)), 'Checking pages…');
});

test('summaryLine: an unreadable page names its side and page', () => {
  assert.equal(lineText(summaryLine({ status: 'failed', reason: "couldn't be read", side: 'right', page: 7 }, 10, 10)),
    "Couldn't check pages: right page 7 couldn't be read");
});

test('mirrorState: after a swap, an unreadable page is reported on the other side', () => {
  const s: CheckState = { status: 'failed', reason: "couldn't be read", side: 'left', page: 7 };
  assert.deepEqual(mirrorState(s), { status: 'failed', reason: "couldn't be read", side: 'right', page: 7 });
  assert.equal(lineText(summaryLine(mirrorState(s), 10, 10)), "Couldn't check pages: right page 7 couldn't be read");
});

test('pairOnScreen: same pair loaded → same', () => {
  assert.equal(pairOnScreen('a.cbz\nb.cbz', 'a.cbz\nb.cbz'), 'same');
});

test('pairOnScreen: still unpacking → unpacking (Delete works as before)', () => {
  assert.equal(pairOnScreen('', 'a.cbz\nb.cbz'), 'unpacking');
});

test('pairOnScreen: the selected pair changed but the screen still shows the old one → different', () => {
  assert.equal(pairOnScreen('a.cbz\nb.cbz', 'c.cbz\nb.cbz'), 'different');
});

test('summaryLine: failed', () => {
  assert.equal(lineText(summaryLine({ status: 'failed', reason: 'boom' }, 10, 10)), "Couldn't check pages: boom");
});

test('summaryLine: all identical', () => {
  const rows: AlignedRow[] = Array.from({ length: 38 }, (_, i) => ({ left: i, right: i, identical: true }));
  const s = done({ kind: 'identical', identicalCount: 38, changed: [], onlyLeft: [], onlyRight: [] }, rows);
  assert.equal(lineText(summaryLine(s, 38, 38)), 'All 38 pages identical — only the names differ');
});

test('summaryLine: same look but re-saved says look the same', () => {
  const rows: AlignedRow[] = [{ left: 0, right: 0, identical: false }, { left: 1, right: 1, identical: true }];
  const s = done({ kind: 'identical', identicalCount: 2, changed: [], onlyLeft: [], onlyRight: [] }, rows);
  assert.equal(lineText(summaryLine(s, 2, 2)), 'All 2 pages look the same — only the names differ');
});

test('summaryLine: changed range plus extra page at the start, with jumps', () => {
  const rows: AlignedRow[] = [{ left: 0, right: null, identical: false }];
  for (let i = 1; i <= 38; i++) rows.push({ left: i, right: i - 1, identical: i !== 21 && i !== 22 });
  const changed = rows.filter(r => r.left === 21 || r.left === 22);
  const s = done({ kind: 'differs', identicalCount: 36, changed, onlyLeft: [0], onlyRight: [] }, rows);
  const parts = summaryLine(s, 39, 38);
  assert.equal(lineText(parts), '36 pages identical · pages 22–23 differ · left has 1 extra page at the start');
  const range = parts.find(p => p.text === '22–23');
  assert.deepEqual(range?.jump, { left: 21, right: 20 });
});

test('summaryLine: extra page at the end on the right uses right numbering', () => {
  const rows: AlignedRow[] = [{ left: 0, right: 0, identical: true }, { left: null, right: 1, identical: false }];
  const s = done({ kind: 'differs', identicalCount: 1, changed: [], onlyLeft: [], onlyRight: [1] }, rows);
  assert.equal(lineText(summaryLine(s, 1, 2)), '1 page identical · right has 1 extra page at the end');
});

test('summaryLine: extra pages in the middle are listed', () => {
  const rows: AlignedRow[] = [];
  for (let i = 0; i < 10; i++) rows.push(i === 4 || i === 8 ? { left: i, right: null, identical: false } : { left: i, right: i - (i > 8 ? 2 : i > 4 ? 1 : 0), identical: true });
  const s = done({ kind: 'differs', identicalCount: 8, changed: [], onlyLeft: [4, 8], onlyRight: [] }, rows);
  assert.equal(lineText(summaryLine(s, 10, 8)), '8 pages identical · left has 2 extra pages: 5, 9');
});

test('summaryLine: more than 6 references collapse into +N more', () => {
  const rows: AlignedRow[] = Array.from({ length: 20 }, (_, i) => ({ left: i, right: i, identical: i % 2 === 1 || i >= 16 }));
  const changed = rows.filter(r => !r.identical);
  const s = done({ kind: 'differs', identicalCount: 12, changed, onlyLeft: [], onlyRight: [] }, rows);
  const parts = summaryLine(s, 20, 20);
  assert.equal(parts.filter(p => p.jump).length, 6);
  assert.ok(lineText(parts).includes('+2 more'));
});

test('summaryLine: no identical pages says so in words', () => {
  const rows: AlignedRow[] = [{ left: 0, right: 0, identical: false }, { left: 1, right: 1, identical: false }];
  const s = done({ kind: 'differs', identicalCount: 0, changed: rows, onlyLeft: [], onlyRight: [] }, rows);
  assert.equal(lineText(summaryLine(s, 2, 2)), 'No pages identical · pages 1–2 differ');
});

test('summaryLine: edition', () => {
  const s = done({ kind: 'edition', identicalCount: 0, changed: [], onlyLeft: [], onlyRight: [] }, []);
  assert.equal(lineText(summaryLine(s, 24, 24)), 'Every page differs a lot — likely a different edition (e.g. colorized)');
});

// ---------- decideKeep ----------
test('decideKeep: no suggestion while checking', () => {
  assert.deepEqual(decideKeep({ status: 'checking' }, facts('a', 10), facts('b', 10)), { keep: null, reason: 'checking pages…' });
});

test('decideKeep: no suggestion when the check failed', () => {
  assert.deepEqual(decideKeep({ status: 'failed', reason: 'x' }, facts('a', 10), facts('b', 10)), { keep: null, reason: "couldn't check pages" });
});

test('decideKeep: identical content ignores tags', () => {
  const s = done({ kind: 'identical', identicalCount: 10, changed: [], onlyLeft: [], onlyRight: [] }, []);
  assert.deepEqual(decideKeep(s, facts('a [Decensored]', 10), facts('b', 10)), { keep: null, reason: 'same content — your pick' });
});

test('decideKeep: edition gives no suggestion', () => {
  const s = done({ kind: 'edition', identicalCount: 0, changed: [], onlyLeft: [], onlyRight: [] }, []);
  assert.deepEqual(decideKeep(s, facts('a [Decensored]', 10), facts('b', 10)), { keep: null, reason: 'different edition — your call' });
});

test('decideKeep: decensored on one side wins', () => {
  assert.deepEqual(decideKeep(differsState(), facts('a [English] [Decensored]', 10), facts('b [English]', 10)), { keep: 'left', reason: 'keep left: decensored' });
});

test('decideKeep: English beats MTL', () => {
  assert.deepEqual(decideKeep(differsState(), facts('a [English]', 10), facts('b [English MTL]', 10)), { keep: 'left', reason: 'keep left: English, not MTL' });
});

test('decideKeep: MTL with more pages beyond the allowance wins', () => {
  assert.deepEqual(decideKeep(differsState(), facts('a [English]', 10), facts('b [MTL]', 13)), { keep: 'right', reason: 'keep right: more pages' });
});

test('decideKeep: English on one side only', () => {
  assert.deepEqual(decideKeep(differsState(), facts('a [English]', 10), facts('b', 10)), { keep: 'left', reason: 'keep left: English' });
});

test('decideKeep: sharper by 10% wins, 9% does not', () => {
  assert.deepEqual(decideKeep(differsState(), facts('a', 10, 1408, 1991), facts('b', 10, 1280, 1810)), { keep: 'left', reason: 'keep left: sharper' });
  assert.deepEqual(decideKeep(differsState(), facts('a', 10, 1395, 1972), facts('b', 10, 1280, 1810)), { keep: null, reason: 'nothing decides — your call' });
});

// ---------- small helpers ----------
test('typicalPage picks the most common size', () => {
  const p = (w: number, h: number, format = 'JPG') => ({ format, width: w, height: h });
  assert.deepEqual(typicalPage([p(10, 20), p(30, 40, 'PNG'), p(30, 40, 'PNG'), null]), p(30, 40, 'PNG'));
  assert.equal(typicalPage([null, null]), null);
});

test('packedFromDates takes the newest plausible date', () => {
  const d = Date.UTC(2020, 0, 1);
  assert.equal(packedFromDates([null, 0, d]), d);
  assert.equal(packedFromDates([null, 0, Date.UTC(1980, 0, 1)]), null);
});

test('formatLocalDate gives yyyy-mm-dd', () => {
  assert.match(formatLocalDate(Date.UTC(2021, 6, 1)), /^\d{4}-\d{2}-\d{2}$/);
});

test('mirrorState swaps every left/right', () => {
  const s = done({ kind: 'differs', identicalCount: 0, changed: [{ left: 1, right: 2, identical: false }], onlyLeft: [3], onlyRight: [] },
    [{ left: 1, right: 2, identical: false }, { left: 3, right: null, identical: false }]);
  assert.deepEqual(mirrorState(s), done({ kind: 'differs', identicalCount: 0, changed: [{ left: 2, right: 1, identical: false }], onlyLeft: [], onlyRight: [3] },
    [{ left: 2, right: 1, identical: false }, { left: null, right: 3, identical: false }]));
});

// ---------- differences / stepper ----------
const extraPlusChanged = (): CheckState => {
  const rows: AlignedRow[] = [{ left: 0, right: null, identical: false }];
  for (let i = 1; i < 28; i++) rows.push({ left: i, right: i - 1, identical: i !== 22 });
  return done({ kind: 'differs', identicalCount: 26, changed: [rows[22]], onlyLeft: [0], onlyRight: [] }, rows);
};

test('listDifferences returns differences in page order', () => {
  assert.deepEqual(listDifferences(extraPlusChanged(), 28, 27), [
    { kind: 'onlyLeft', left: 0, right: 0 },
    { kind: 'changed', left: 22, right: 21 },
  ]);
});

test('listDifferences gives a middle extra page its nearest neighbour', () => {
  const rows: AlignedRow[] = [{ left: 0, right: 0, identical: true }, { left: 1, right: null, identical: false }, { left: 2, right: 1, identical: true }];
  const s = done({ kind: 'differs', identicalCount: 2, changed: [], onlyLeft: [1], onlyRight: [] }, rows);
  assert.deepEqual(listDifferences(s, 3, 2), [{ kind: 'onlyLeft', left: 1, right: 0 }]);
});

test('listDifferences is empty unless the check is done', () => {
  assert.deepEqual(listDifferences({ status: 'checking' }, 5, 5), []);
});

test('differenceAt finds the difference on screen', () => {
  const diffs = listDifferences(extraPlusChanged(), 28, 27);
  assert.equal(differenceAt(diffs, 22, 21), 1);
  assert.equal(differenceAt(diffs, 5, 4), null);
  assert.equal(differenceAt(diffs, 0, 7), 0);
});

test('stepLabel wording', () => {
  const diffs = listDifferences(extraPlusChanged(), 28, 27);
  assert.equal(stepLabel(diffs, null), '2 differences');
  assert.equal(stepLabel(diffs, 0), 'difference 1 of 2');
  assert.equal(stepLabel(diffs.slice(0, 1), null), '1 difference');
  assert.equal(stepLabel([], null), '');
});
