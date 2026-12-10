import { test } from 'node:test';
import assert from 'node:assert/strict';
import { packedFromTimes, dropUnpackTimes } from './packed-date.ts';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 10, 13, 0, 0);

test('packedFromTimes: newest plausible time wins', () => {
  assert.equal(packedFromTimes([Date.UTC(2020, 0, 1), Date.UTC(2021, 6, 1), null], NOW), Date.UTC(2021, 6, 1));
});

test('packedFromTimes: before 1990 is unknown', () => {
  assert.equal(packedFromTimes([Date.UTC(1980, 0, 1)], NOW), null);
});

test('packedFromTimes: a corrupt far-future date (e.g. 2107) is unknown, not "newer"', () => {
  assert.equal(packedFromTimes([Date.UTC(2107, 11, 31), Date.UTC(2019, 4, 2)], NOW), Date.UTC(2019, 4, 2));
});

test('packedFromTimes: up to a day ahead is allowed (time zones)', () => {
  assert.equal(packedFromTimes([NOW + DAY / 2], NOW), NOW + DAY / 2);
});

test('packedFromTimes: no times at all → unknown', () => {
  assert.equal(packedFromTimes([null, null], NOW), null);
  assert.equal(packedFromTimes([], NOW), null);
});

test('dropUnpackTimes: a 7z without stored times gets the unpack moment — treated as unknown', () => {
  const started = NOW;
  assert.deepEqual(dropUnpackTimes([started + 300, started + 900], started), [null, null]);
});

test('dropUnpackTimes: real stored times are kept', () => {
  const started = NOW;
  const stored = Date.UTC(2021, 0, 7);
  assert.deepEqual(dropUnpackTimes([stored, null], started), [stored, null]);
});

test('dropUnpackTimes: a time just before the unpack (2 s clock slack) is also unknown', () => {
  assert.deepEqual(dropUnpackTimes([NOW - 1500], NOW), [null]);
});
