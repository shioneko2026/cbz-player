// Compare 2 "packed" date rules, kept import-free so node --test can check them directly.
// The packed date is the newest page time inside an archive; anything that can't be a
// real packing time counts as unknown, so the summary shows "unknown" instead of a fake date.

const EARLIEST_PLAUSIBLE = Date.UTC(1990, 0, 1);
const FUTURE_SLACK_MS = 86_400_000;   // allow up to a day ahead (time zones, camera clocks)
const UNPACK_SLACK_MS = 2_000;        // clock slack around the moment 7-Zip unpacked the pages

/** Newest page time that could be a real packing time, or null when none is. */
export function packedFromTimes(times: (number | null)[], nowMs: number): number | null {
  let best: number | null = null;
  for (const t of times) {
    if (t === null || !Number.isFinite(t)) continue;
    if (t < EARLIEST_PLAUSIBLE || t > nowMs + FUTURE_SLACK_MS) continue;
    if (best === null || t > best) best = t;
  }
  return best;
}

/**
 * Pages unpacked to disk by 7-Zip carry their stored time, or — when the archive
 * stored none — the moment they were written. Those are not packing times: treat
 * any time at or after the unpack started (minus a little clock slack) as unknown.
 */
export function dropUnpackTimes(times: (number | null)[], unpackStartedMs: number): (number | null)[] {
  return times.map(t => (t !== null && t >= unpackStartedMs - UNPACK_SLACK_MS ? null : t));
}
