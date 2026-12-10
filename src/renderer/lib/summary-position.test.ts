import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampOffset, movedEnough, readSavedOffset } from './summary-position.ts';

// Viewer area 1000×800; the box sits at its home spot 300..800 × 160..460 when not moved.
const AREA = { left: 0, top: 0, width: 1000, height: 800 };
const HOME = { left: 300, top: 160, width: 500, height: 300 };

test('clampOffset: a move that stays inside the area is kept', () => {
  assert.deepEqual(clampOffset({ x: 100, y: 50 }, HOME, AREA), { x: 100, y: 50 });
});

test('clampOffset: dragged past the right edge stops at the edge', () => {
  assert.deepEqual(clampOffset({ x: 900, y: 0 }, HOME, AREA), { x: 200, y: 0 });
});

test('clampOffset: dragged past the top-left stops at the corner', () => {
  assert.deepEqual(clampOffset({ x: -900, y: -900 }, HOME, AREA), { x: -300, y: -160 });
});

test('clampOffset: a saved spot from a bigger window is pulled back into a smaller one', () => {
  const small = { left: 0, top: 0, width: 700, height: 500 };
  const home = { left: 100, top: 100, width: 500, height: 300 };
  assert.deepEqual(clampOffset({ x: 400, y: 400 }, home, small), { x: 100, y: 100 });
});

test('clampOffset: a box larger than the area pins to its top-left', () => {
  const tiny = { left: 0, top: 0, width: 400, height: 200 };
  const home = { left: -50, top: 40, width: 500, height: 300 };
  assert.deepEqual(clampOffset({ x: 30, y: 30 }, home, tiny), { x: 50, y: -40 });
});

test('movedEnough: a click jiggle is not a drag', () => {
  assert.equal(movedEnough(2, 2), false);
  assert.equal(movedEnough(0, 4), true);
  assert.equal(movedEnough(-3, 3), true);
});

test('readSavedOffset: nothing saved → home position, no problem', () => {
  assert.deepEqual(readSavedOffset(undefined), { offset: { x: 0, y: 0 }, problem: false });
});

test('readSavedOffset: a saved spot is used', () => {
  assert.deepEqual(readSavedOffset({ x: 120, y: -40 }), { offset: { x: 120, y: -40 }, problem: false });
});

test('readSavedOffset: an unreadable saved value → home position, flagged', () => {
  assert.deepEqual(readSavedOffset({ x: 'a', y: 3 }), { offset: { x: 0, y: 0 }, problem: true });
  assert.deepEqual(readSavedOffset(42), { offset: { x: 0, y: 0 }, problem: true });
  assert.deepEqual(readSavedOffset({ x: Infinity, y: 0 }), { offset: { x: 0, y: 0 }, problem: true });
});
