// Compare 2 summary on the centre divider: the page-check line, the side-by-side
// facts, the suggested Delete, and the filenames — or, when collapsed (Tab), a
// one-line pill with only what differs. Design: vault "Compare Summary Spec.md" §4–§5.

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { clampOffset, movedEnough, type Offset } from '../lib/summary-position';
import {
  summaryLine, decideKeep, pageAllowance, typicalPage, formatLocalDate, nameDiff, stepLabel, SHARPER_PERCENT,
  type CheckState, type SideFacts, type Side, type Difference,
} from '../lib/compare-logic';

export interface CompareSummaryProps {
  check: CheckState;
  left: SideFacts | null;
  right: SideFacts | null;
  leftPageCount: number;
  rightPageCount: number;
  open: boolean;
  darkMode: boolean;
  onJump: (l: number | null, r: number | null) => void;
  diffs: Difference[];
  currentDiff: number | null;
  onStep: (delta: 1 | -1) => void;
  onDelete: (side: Side) => void;
  deleteHover: Side | null;            // owned by CompareViewer, so the box and the pages never disagree
  onHoverDelete: (side: Side | null) => void;
  leftName: string;                    // playlist names, shown until the facts arrive (or if they never do)
  rightName: string;
  offset: Offset;                      // saved spot, relative to home (box and pill share it)
  onMoved: (o: Offset) => void;        // called once when a drag ends
  onToggleOpen: () => void;            // double-click on empty space: box <-> pill
}

export const DELETE_RED = '#ef1f1f';
export const KEEP_GREEN_DARK = '#1EFF53';
export const KEEP_GREEN_LIGHT = '#15803d';
export const MARK_ORANGE = '#f59e0b';

// U+FE0E asks for the plain text arrow; without it Windows draws ◀ ▶ as blue emoji squares.
const L_ARROW = '\u25C0\uFE0E', R_ARROW = '\u25B6\uFE0E';

function formatMB(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Both sizes, in MB — or in KB when MB rounding would show two equal numbers for different sizes. */
function sizePair(a: number, b: number): [string, string] {
  const ma = formatMB(a), mb = formatMB(b);
  if (ma !== mb || a === b) return [ma, mb];
  return [`${Math.round(a / 1024)} KB`, `${Math.round(b / 1024)} KB`];
}

type Winner = Side | 'same' | 'close' | null;   // close = differs but not by enough to win

export default function CompareSummary(props: CompareSummaryProps) {
  const { check, left, right, leftPageCount, rightPageCount, open, darkMode, onJump, diffs, currentDiff, onStep, onDelete, deleteHover: hover, onHoverDelete } = props;
  const setHoverBoth = onHoverDelete;

  // ---- moving: drag from any empty spot; double-click an empty spot to shrink / grow ----
  // `shown` is the offset on screen: the saved spot clamped into the compare area, or the
  // live spot while dragging. It is only saved (onMoved) when the drag ends.
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [shown, setShown] = useState<Offset>(props.offset);
  const shownRef = useRef<Offset>(props.offset);
  shownRef.current = shown;
  const drag = useRef<{ id: number; sx: number; sy: number; start: Offset; moving: boolean } | null>(null);
  const justDragged = useRef(false);
  const fit = useCallback((o: Offset): Offset => {
    const el = rootRef.current;
    const area = el?.offsetParent as HTMLElement | null | undefined;
    if (!el || !area) return o;
    const r = el.getBoundingClientRect();
    const a = area.getBoundingClientRect();
    const home = { left: r.left - shownRef.current.x, top: r.top - shownRef.current.y, width: r.width, height: r.height };
    return clampOffset(o, home, { left: a.left, top: a.top, width: a.width, height: a.height });
  }, []);
  const savedRef = useRef(props.offset);
  savedRef.current = props.offset;
  useLayoutEffect(() => { if (!drag.current?.moving) setShown(fit(props.offset)); }, [fit, props.offset.x, props.offset.y, open]);
  useEffect(() => {
    const onResize = () => setShown(fit(savedRef.current));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [fit]);
  const onEmpty = (t: EventTarget) => !(t instanceof Element && t.closest('button, a, input'));
  const moveHandlers = {
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => {
      justDragged.current = false;
      if (e.button !== 0 || !onEmpty(e.target)) return;
      drag.current = { id: e.pointerId, sx: e.clientX, sy: e.clientY, start: shownRef.current, moving: false };
      // Capture now, not once the drag starts: a fast first move can already be outside the box.
      e.currentTarget.setPointerCapture(e.pointerId);
    },
    onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => {
      const d = drag.current;
      if (!d || d.id !== e.pointerId) return;
      const dx = e.clientX - d.sx, dy = e.clientY - d.sy;
      if (!d.moving) {
        if (!movedEnough(dx, dy)) return;
        d.moving = true;
      }
      setShown(fit({ x: d.start.x + dx, y: d.start.y + dy }));
    },
    onPointerUp: (e: React.PointerEvent<HTMLDivElement>) => {
      const d = drag.current;
      drag.current = null;
      if (!d || d.id !== e.pointerId || !d.moving) return;
      justDragged.current = true;
      props.onMoved(shownRef.current);
    },
    onPointerCancel: () => { drag.current = null; },
    onDoubleClick: (e: React.MouseEvent<HTMLDivElement>) => {
      if (justDragged.current || !onEmpty(e.target)) return;
      props.onToggleOpen();
    },
  };
  const moveStyle: React.CSSProperties = { transform: `translate(${shown.x}px, ${shown.y}px)` };

  const green = darkMode ? KEEP_GREEN_DARK : KEEP_GREEN_LIGHT;
  const orange = darkMode ? '#fbbf24' : '#b45309';
  const strong = darkMode ? '#ffffff' : '#18181b';
  const muted = darkMode ? '#a1a1aa' : '#52525b';
  const faint = darkMode ? '#71717a' : '#71717a';
  const failedRed = darkMode ? '#f87171' : '#b91c1c';

  // ---- facts ----
  const facts = left && right ? { left, right } : null;
  const decision = facts ? decideKeep(check, facts.left, facts.right) : { keep: null, reason: 'checking pages…' };
  const deleteSide: Side | null = decision.keep ? (decision.keep === 'left' ? 'right' : 'left') : null;

  const pagesWinner: Winner = (() => {
    const d = leftPageCount - rightPageCount;
    if (d === 0) return 'same';
    if (Math.abs(d) <= pageAllowance(Math.max(leftPageCount, rightPageCount))) return 'close';
    return d > 0 ? 'left' : 'right';
  })();
  const sizes = facts ? sizePair(facts.left.sizeBytes, facts.right.sizeBytes) : null;
  const sizeWinner: Winner = !facts ? null : facts.left.sizeBytes === facts.right.sizeBytes ? 'same' : facts.left.sizeBytes > facts.right.sizeBytes ? 'left' : 'right';
  const lp = facts ? typicalPage(facts.left.pages) : null;
  const rp = facts ? typicalPage(facts.right.pages) : null;
  const resWinner: Winner = (() => {
    if (!lp || !rp) return null;
    const le = Math.max(lp.width, lp.height), re = Math.max(rp.width, rp.height);
    if (lp.width === rp.width && lp.height === rp.height) return 'same';
    if (le * 100 >= re * (100 + SHARPER_PERCENT)) return 'left';
    if (re * 100 >= le * (100 + SHARPER_PERCENT)) return 'right';
    return 'close';
  })();
  const sameFormat = lp && rp ? lp.format === rp.format : null;
  const packed = facts ? { l: facts.left.packedMs, r: facts.right.packedMs } : null;
  const packedOrder: Winner = (() => {
    if (!packed || packed.l === null || packed.r === null) return null;
    if (formatLocalDate(packed.l) === formatLocalDate(packed.r)) return 'same';
    return packed.l > packed.r ? 'left' : 'right';   // the NEWER one
  })();
  const names = facts ? nameDiff(facts.left.name, facts.right.name)
    : (props.leftName && props.rightName ? nameDiff(props.leftName, props.rightName) : null);
  const namesDiffer = !!names && (names.left.some(s => s.differs) || names.right.some(s => s.differs));

  // ---- pieces ----
  const label = (text: string, w: Winner) => {
    const arrowL = w === 'left' ? <span style={{ color: green }}>{L_ARROW} </span> : null;
    const arrowR = w === 'right' ? <span style={{ color: green }}> {R_ARROW}</span> : null;
    const sign = w === 'same' ? '=' : w === 'close' ? '≈' : null;
    return (
      <div className="text-center text-[11px] tracking-[0.08em]" style={{ color: faint }}>
        {arrowL}{sign && `${sign} `}{text}{sign && ` ${sign}`}{arrowR}
      </div>
    );
  };
  const value = (text: string, side: Side, w: Winner, opts?: { neutralStrong?: boolean }) => {
    const color = w === side ? green : w === 'left' || w === 'right' ? muted : opts?.neutralStrong ? strong : muted;
    return (
      <div className={side === 'left' ? 'text-right' : 'text-left'} style={{ color, fontWeight: w === side ? 700 : 400 }}>{text}</div>
    );
  };
  const tag = (text: 'newer' | 'older') => (
    <span
      className="inline-block text-[10px] font-semibold uppercase tracking-[0.06em] rounded-full px-[7px] py-px align-[2px]"
      style={text === 'newer' ? { color: '#7dd3fc', border: '1px solid #0369a1' } : { color: muted, border: `1px solid ${darkMode ? '#52525b' : '#a1a1aa'}` }}
    >{text}</span>
  );
  const dateCell = (side: Side) => {
    const ms = side === 'left' ? packed?.l : packed?.r;
    if (!packed) return <div className={side === 'left' ? 'text-right' : 'text-left'} style={{ color: muted }}>…</div>;
    if (ms === null || ms === undefined) return <div className={side === 'left' ? 'text-right' : 'text-left'} style={{ color: muted }}>unknown</div>;
    const t = packedOrder === side ? tag('newer') : packedOrder === 'left' || packedOrder === 'right' ? tag('older') : null;
    return (
      <div className={side === 'left' ? 'text-right' : 'text-left'} style={{ color: muted }}>
        {side === 'left' && t && <>{t} </>}{formatLocalDate(ms)}{side === 'right' && t && <> {t}</>}
      </div>
    );
  };

  const deleteButton = (side: Side, small?: boolean) => {
    const isDelete = deleteSide === side;
    const isKeep = deleteSide !== null && !isDelete;
    const style: React.CSSProperties = isDelete
      ? { background: DELETE_RED, color: '#fff', fontWeight: 700, boxShadow: '0 0 14px 2px rgba(239,31,31,.65)', border: `1px solid ${DELETE_RED}` }
      : isKeep
        ? { background: 'transparent', color: darkMode ? 'rgba(252,165,165,.6)' : 'rgba(185,28,28,.6)', border: '1px solid rgba(239,31,31,.35)', fontWeight: 600 }
        : { background: 'transparent', color: darkMode ? '#fca5a5' : '#b91c1c', border: `1px solid ${darkMode ? '#991b1b' : '#fca5a5'}`, fontWeight: 600 };
    return (
      <button
        type="button"
        tabIndex={-1}
        title=""
        onClick={() => onDelete(side)}
        onMouseEnter={() => setHoverBoth(side)}
        onMouseLeave={() => setHoverBoth(null)}
        className={`rounded-md transition-shadow ${small ? 'px-2.5 py-0.5 text-xs' : 'px-3.5 py-1.5 text-[13px]'}`}
        style={style}
      >Delete {side === 'left' ? 'Left' : 'Right'}</button>
    );
  };

  const nameLine = (side: Side) => {
    const segs = names ? names[side] : null;
    const glow = hover === side ? DELETE_RED : hover !== null ? green : null;
    return (
      <div style={glow ? { color: glow, textShadow: `0 0 8px ${glow}` } : { color: muted }}>
        {side === 'left' ? `${L_ARROW} ` : `${R_ARROW} `}
        {segs ? segs.map((s, i) => s.differs
          ? <span key={i} className="rounded px-0.5" style={glow ? undefined : { color: orange, background: darkMode ? 'rgba(251,191,36,.12)' : 'rgba(180,83,9,.10)' }}>{s.text}</span>
          : <React.Fragment key={i}>{s.text}</React.Fragment>) : '…'}
      </div>
    );
  };

  const lineParts = summaryLine(check, leftPageCount, rightPageCount);
  const lineColor = check.status === 'failed' ? failedRed : orange;

  const panel = darkMode
    ? 'bg-zinc-950/90 border-zinc-700 text-zinc-200 shadow-[0_8px_30px_rgba(0,0,0,.6)]'
    : 'bg-white/95 border-zinc-300 text-zinc-800 shadow-[0_8px_30px_rgba(0,0,0,.18)]';

  // ---- pill (Tab) ----
  if (!open) {
    const bits: { text: string; color?: string }[] = [];
    if (check.status === 'checking') bits.push({ text: 'checking…' });
    else if (check.status === 'failed') bits.push({ text: 'check failed', color: failedRed });
    else if (check.result.kind === 'identical') bits.push({ text: 'same pages' });
    else if (check.result.kind === 'edition') bits.push({ text: 'different edition' });
    else bits.push({ text: diffs.length === 1 ? '1 page difference' : `${diffs.length} page differences`, color: orange });
    if (leftPageCount !== rightPageCount) bits.push({ text: `${leftPageCount} ≠ ${rightPageCount} pages` });
    if (resWinner === 'left' || resWinner === 'right') bits.push({ text: resWinner === 'left' ? `${L_ARROW} sharper` : `sharper ${R_ARROW}`, color: green });
    if (sizeWinner === 'left' || sizeWinner === 'right') bits.push({ text: sizeWinner === 'left' ? `${L_ARROW} bigger` : `bigger ${R_ARROW}` });
    if (namesDiffer) bits.push({ text: 'names differ' });
    return (
      <div ref={rootRef} {...moveHandlers} style={moveStyle} title="Drag to move · Double-click for the full summary (Tab)"
        className={`absolute left-1/2 -translate-x-1/2 top-[20%] z-20 flex items-center gap-3 rounded-full border px-3 py-1.5 text-xs select-none cursor-grab active:cursor-grabbing ${panel}`}>
        {deleteButton('left', true)}
        <span className="whitespace-nowrap tabular-nums">
          {bits.map((b, i) => (
            <React.Fragment key={i}>{i > 0 && <span style={{ color: faint }}> | </span>}<span style={b.color ? { color: b.color } : undefined}>{b.text}</span></React.Fragment>
          ))}
        </span>
        {deleteButton('right', true)}
      </div>
    );
  }

  // ---- full box ----
  const grid = 'grid grid-cols-[1fr_130px_1fr] gap-x-3.5';
  return (
    <div ref={rootRef} {...moveHandlers} style={moveStyle} title="Drag to move · Double-click to shrink (Tab)"
      className={`absolute left-1/2 -translate-x-1/2 top-[20%] z-20 w-[533px] max-w-[90%] rounded-[10px] border px-[18px] py-3.5 flex flex-col gap-3 select-none cursor-grab active:cursor-grabbing ${panel}`}>
      <div className="text-center text-[13px] font-semibold leading-normal" style={{ color: lineColor }}>
        {lineParts.map((p, i) => {
          const jump = p.jump;
          if (!jump) return <React.Fragment key={i}>{p.text}</React.Fragment>;
          return (
            <button key={i} type="button" tabIndex={-1} title="Show these pages" onClick={() => onJump(jump.left, jump.right)}
              className="font-bold underline underline-offset-[3px] hover:opacity-80" style={{ color: lineColor }}>{p.text}</button>
          );
        })}
      </div>

      {diffs.length > 0 && (
        <div className="flex items-center justify-center gap-2.5 text-xs" style={{ color: muted }}>
          <button type="button" tabIndex={-1} aria-label="Previous difference" title="Previous difference ( , )" onClick={() => onStep(-1)}
            className={`w-7 h-6 rounded-md border ${darkMode ? 'bg-zinc-800 border-zinc-700 hover:bg-zinc-700' : 'bg-zinc-100 border-zinc-300 hover:bg-zinc-200'}`}>‹</button>
          <span className="min-w-[120px] text-center tabular-nums">{stepLabel(diffs, currentDiff)}</span>
          <button type="button" tabIndex={-1} aria-label="Next difference" title="Next difference ( . )" onClick={() => onStep(1)}
            className={`w-7 h-6 rounded-md border ${darkMode ? 'bg-zinc-800 border-zinc-700 hover:bg-zinc-700' : 'bg-zinc-100 border-zinc-300 hover:bg-zinc-200'}`}>›</button>
        </div>
      )}

      <div className={`${grid} gap-y-[7px] items-baseline text-[15px] tabular-nums`}>
        {value(String(leftPageCount), 'left', pagesWinner, { neutralStrong: true })}
        {label('PAGES', pagesWinner)}
        {value(String(rightPageCount), 'right', pagesWinner, { neutralStrong: true })}

        {value(sizes ? sizes[0] : '…', 'left', sizeWinner)}
        {label('SIZE', sizeWinner)}
        {value(sizes ? sizes[1] : '…', 'right', sizeWinner)}

        {value(!facts ? '…' : lp ? `${lp.width} × ${lp.height}` : 'unknown', 'left', resWinner)}
        {label('RESOLUTION', resWinner)}
        {value(!facts ? '…' : rp ? `${rp.width} × ${rp.height}` : 'unknown', 'right', resWinner)}

        {value(!facts ? '…' : lp?.format ?? 'unknown', 'left', sameFormat ? 'same' : null, { neutralStrong: sameFormat === false })}
        {label('FORMAT', sameFormat ? 'same' : null)}
        {value(!facts ? '…' : rp?.format ?? 'unknown', 'right', sameFormat ? 'same' : null, { neutralStrong: sameFormat === false })}

        {dateCell('left')}
        <div className="text-center text-[11px] tracking-[0.08em]" style={{ color: faint }}>PACKED</div>
        {dateCell('right')}
      </div>

      <div className={`${grid} items-center`}>
        <div className="flex justify-end">{deleteButton('left')}</div>
        <div className="text-center text-[11px] leading-tight" style={{ color: decision.keep ? green : faint }}>{decision.reason}</div>
        <div>{deleteButton('right')}</div>
      </div>

      <div className={`border-t pt-2.5 text-xs leading-normal flex flex-col gap-0.5 break-words ${darkMode ? 'border-zinc-700' : 'border-zinc-300'}`}>
        {nameLine('left')}
        {nameLine('right')}
      </div>
    </div>
  );
}
