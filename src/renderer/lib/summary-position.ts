// Compare 2 summary position: the box and the pill share one offset from their home spot
// (centred, near the top of the compare area). Import-free so node --test can check it.

export interface Offset { x: number; y: number }
export interface Rect { left: number; top: number; width: number; height: number }

/** A press only becomes a drag after the pointer moves this far, so clicks and double-clicks stay clicks. */
export const DRAG_START_PX = 4;

/**
 * Keep the element fully inside the area. `home` is where the element sits with no offset,
 * in the same coordinates as `area`. An element larger than the area pins to its top-left.
 */
export function clampOffset(offset: Offset, home: Rect, area: Rect): Offset {
  const axis = (v: number, homeStart: number, homeSize: number, areaStart: number, areaSize: number) => {
    const min = areaStart - homeStart;
    const max = areaStart + areaSize - (homeStart + homeSize);
    if (max < min) return min;
    return Math.min(Math.max(v, min), max);
  };
  return {
    x: axis(offset.x, home.left, home.width, area.left, area.width),
    y: axis(offset.y, home.top, home.height, area.top, area.height),
  };
}

export function movedEnough(dx: number, dy: number): boolean {
  return Math.hypot(dx, dy) >= DRAG_START_PX;
}

/** Saved setting → offset. Missing = home. Unreadable = home, flagged so the app can say so. */
export function readSavedOffset(v: unknown): { offset: Offset; problem: boolean } {
  const home = { offset: { x: 0, y: 0 }, problem: false };
  if (v === undefined || v === null) return home;
  if (typeof v === 'object') {
    const { x, y } = v as Record<string, unknown>;
    if (typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y)) {
      return { offset: { x, y }, problem: false };
    }
  }
  return { offset: { x: 0, y: 0 }, problem: true };
}
