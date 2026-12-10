import React, { useState, useEffect, useLayoutEffect, useRef, useCallback, useMemo } from 'react';
import CompareSummary, { DELETE_RED, KEEP_GREEN_DARK, KEEP_GREEN_LIGHT, MARK_ORANGE } from './CompareSummary';
import { listDifferences, differenceAt, type CheckState, type SideFacts, type Side } from '../lib/compare-logic';
import type { Offset } from '../lib/summary-position';

interface CompareViewerProps {
  leftImages: string[];
  leftExtractionId: string;
  leftName: string;
  rightImages: string[];
  rightExtractionId: string;
  rightName: string;
  // Compare 2 summary (already mirrored by the caller when the sides are swapped)
  check: CheckState;
  leftFacts: SideFacts | null;
  rightFacts: SideFacts | null;
  darkMode: boolean;
  summaryOpen: boolean;            // Compare 2 summary: full box (true) or pill (false)
  onToggleSummary: () => void;
  summaryOffset: Offset;           // where the summary was dragged to (shared by box and pill)
  onSummaryMoved: (o: Offset) => void;
  onDeleteLeft?: () => void;
  onDeleteRight?: () => void;
  onSwap?: () => void;
  onExit?: () => void;
}

function imageUrl(extractionId: string, filename: string): string {
  return `cbz-image://host/${extractionId}/${filename}`;
}

function useImageRetry(maxRetries = 3, delay = 500) {
  const retryCountRef = React.useRef<Map<string, number>>(new Map());
  const handleError = React.useCallback((e: React.SyntheticEvent<HTMLImageElement>) => {
    const img = e.currentTarget;
    const src = img.src.split('?')[0];
    const count = retryCountRef.current.get(src) ?? 0;
    if (count < maxRetries) {
      retryCountRef.current.set(src, count + 1);
      setTimeout(() => { img.src = src + `?retry=${count + 1}&t=${Date.now()}`; }, delay);
    }
  }, [maxRetries, delay]);
  const reset = React.useCallback(() => { retryCountRef.current.clear(); }, []);
  return { handleError, reset };
}

type FitMode = 'fit-page' | 'fit-width' | 'fit-height';
type Rect = { left: number; top: number; width: number; height: number };
type Mark = 'delete' | 'keep' | 'diff' | 'dim' | null;

/** The page art's on-screen box inside its side panel (object-fit: contain leaves bars around it in Fit mode). */
function artRect(img: HTMLImageElement | null, box: HTMLDivElement | null, fitMode: FitMode): Rect | null {
  if (!img || !box || !img.naturalWidth || !img.naturalHeight) return null;
  const r = img.getBoundingClientRect(), b = box.getBoundingClientRect();
  let x = r.left, y = r.top, w = r.width, h = r.height;
  if (fitMode === 'fit-page') {
    const s = Math.min(r.width / img.naturalWidth, r.height / img.naturalHeight);
    w = img.naturalWidth * s; h = img.naturalHeight * s;
    x = r.left + (r.width - w) / 2; y = r.top + (r.height - h) / 2;
  }
  return { left: Math.round(x - b.left), top: Math.round(y - b.top), width: Math.round(w), height: Math.round(h) };
}

function sameRect(a: Rect | null, b: Rect | null): boolean {
  return a === b || (!!a && !!b && a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height);
}

export default function CompareViewer(props: CompareViewerProps) {
  const {
    leftImages, leftExtractionId, leftName,
    rightImages, rightExtractionId, rightName,
    darkMode, onDeleteLeft, onDeleteRight, onSwap, onExit,
    check, leftFacts, rightFacts, summaryOpen, onToggleSummary, summaryOffset, onSummaryMoved,
  } = props;

  const [leftPage, setLeftPage] = useState(0);
  const [rightPage, setRightPage] = useState(0);
  const [synced, setSynced] = useState(true);
  // Offset between right and left pages (right - left) captured when sync is
  // enabled. Allows the user to manually align two doujins that have a page
  // offset (e.g. one has a blank insert page) by: disable sync, navigate each
  // side independently to the matching pages, re-enable sync. From then on,
  // navigation moves both sides by the same delta, preserving the alignment.
  // At default (both pages 0, sync enabled), offset = 0 — same as old behavior.
  const [syncOffset, setSyncOffset] = useState(0);
  const [fitMode, setFitMode] = useState<FitMode>('fit-page');
  const [zoom, setZoom] = useState(1);
  const [showControls, setShowControls] = useState(true);
  const { handleError: handleImgError, reset: resetRetries } = useImageRetry();
  const [hoveredSide, setHoveredSide] = useState<'left' | 'right' | null>(null);
  const hideTimerRef = useRef<number | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const [lockedSideWidth, setLockedSideWidth] = useState<number | null>(null);
  const [deleteHover, setDeleteHover] = useState<Side | null>(null);
  const imgRefs = { left: useRef<HTMLImageElement>(null), right: useRef<HTMLImageElement>(null) };
  const boxRefs = { left: useRef<HTMLDivElement>(null), right: useRef<HTMLDivElement>(null) };
  const [rects, setRects] = useState<{ left: Rect | null; right: Rect | null }>({ left: null, right: null });

  // Lock each side's width when compare mode starts
  useEffect(() => {
    if (containerRef.current && lockedSideWidth === null) {
      const w = Math.floor(containerRef.current.clientWidth / 2);
      setLockedSideWidth(w);
    }
  }, [lockedSideWidth]);

  const leftTotal = leftImages.length;
  const rightTotal = rightImages.length;

  // Page navigation. When sync is on, the "other" side targets `clamped +/-
  // syncOffset` and is clamped to its own range. If the offset would push the
  // other side past its boundary, that side sticks at the boundary while this
  // side continues — preserves the "keep scrolling the longer file alone"
  // behavior the user relies on. When the navigating side comes back into the
  // range where the offset is satisfiable, sync re-engages automatically.
  const goLeftPage = useCallback((p: number) => {
    const clamped = Math.max(0, Math.min(p, leftTotal - 1));
    setLeftPage(clamped);
    if (synced) {
      const targetRight = clamped + syncOffset;
      setRightPage(Math.max(0, Math.min(targetRight, rightTotal - 1)));
    }
  }, [leftTotal, rightTotal, synced, syncOffset]);

  const goRightPage = useCallback((p: number) => {
    const clamped = Math.max(0, Math.min(p, rightTotal - 1));
    setRightPage(clamped);
    if (synced) {
      const targetLeft = clamped - syncOffset;
      setLeftPage(Math.max(0, Math.min(targetLeft, leftTotal - 1)));
    }
  }, [leftTotal, rightTotal, synced, syncOffset]);

  // Toggling sync ON captures the current offset (rightPage - leftPage) so the
  // user's manual alignment is preserved. Toggling sync OFF doesn't reset the
  // offset — it just stops applying it during navigation. Used by the middle-click
  // handler (container onMouseDown) and the on-screen sync button.
  const toggleSync = useCallback(() => {
    setSynced(prev => {
      const next = !prev;
      if (next) setSyncOffset(rightPage - leftPage);
      return next;
    });
  }, [leftPage, rightPage]);

  // Compare 2 summary: jump both sides to an aligned pair and keep them aligned
  // from there — the same as lining them up by hand and turning sync back on.
  const jumpTo = useCallback((l: number | null, r: number | null) => {
    const cl = l === null ? null : Math.max(0, Math.min(l, leftTotal - 1));
    const cr = r === null ? null : Math.max(0, Math.min(r, rightTotal - 1));
    if (cl !== null) setLeftPage(cl);
    if (cr !== null) setRightPage(cr);
    if (cl !== null && cr !== null) { setSyncOffset(cr - cl); setSynced(true); }
  }, [leftTotal, rightTotal]);

  const diffs = useMemo(() => listDifferences(check, leftTotal, rightTotal), [check, leftTotal, rightTotal]);
  const currentDiff = differenceAt(diffs, leftPage, rightPage);   // from the pages on screen, never stored
  const stepDiff = useCallback((delta: 1 | -1) => {
    const n = diffs.length;
    if (n === 0) return;
    let i: number;
    if (currentDiff !== null) i = (currentDiff + delta + n) % n;
    else if (delta === 1) { i = diffs.findIndex(d => d.left > leftPage); if (i < 0) i = 0; }
    else { i = -1; diffs.forEach((d, k) => { if (d.left < leftPage) i = k; }); if (i < 0) i = n - 1; }
    jumpTo(diffs[i].left, diffs[i].right);
  }, [diffs, currentDiff, leftPage, jumpTo]);

  // A Delete-hover glow must never outlive the pointer: clear it when the pair
  // changes or the window loses focus (mouseleave doesn't always arrive then).
  useEffect(() => { setDeleteHover(null); }, [leftName, rightName]);
  useEffect(() => {
    const clear = () => setDeleteHover(null);
    window.addEventListener('blur', clear);
    return () => window.removeEventListener('blur', clear);
  }, []);

  // Where each page's art sits on screen, for the hover / difference outlines.
  const measure = useCallback(() => {
    const next = { left: artRect(imgRefs.left.current, boxRefs.left.current, fitMode), right: artRect(imgRefs.right.current, boxRefs.right.current, fitMode) };
    setRects(prev => (sameRect(prev.left, next.left) && sameRect(prev.right, next.right) ? prev : next));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fitMode]);
  useLayoutEffect(() => { measure(); }, [measure, zoom, leftPage, rightPage, lockedSideWidth]);
  useEffect(() => {
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [measure]);

  // Keyboard/scroll navigation based on hovered side
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { onExit?.(); return; }
      // Tab: full summary box <-> pill. Not while typing in a text box (playlist
      // search), and preventDefault so it never moves keyboard focus.
      if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) {
        const el = document.activeElement;
        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || (el instanceof HTMLElement && el.isContentEditable)) return;
        e.preventDefault();
        onToggleSummary();
        return;
      }
      // , and . step through the page differences (the < > keys, like the ‹ › buttons).
      if ((e.key === ',' || e.key === '.') && !e.ctrlKey && !e.altKey && !e.metaKey) {
        const el = document.activeElement;
        if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || (el instanceof HTMLElement && el.isContentEditable)) return;
        e.preventDefault();
        stepDiff(e.key === ',' ? -1 : 1);
        return;
      }
      // F11 handled by Electron menu bar accelerator — don't duplicate here
      // Sync toggle moved to MIDDLE-CLICK (see the container's onMouseDown). Ctrl+I
      // is now the global Immerse toggle, so it must NOT be captured here anymore.
      // Ctrl+SHIFT+F cycles fit mode: Fit → Height → Width → Fit. Same behavior
      // as the main CbzViewer; local to this component because fitMode is local.
      // It moved off plain Ctrl+F in session 15, which now focuses the search box.
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setFitMode(curr => {
          const cycle: FitMode[] = ['fit-page', 'fit-height', 'fit-width'];
          return cycle[(cycle.indexOf(curr) + 1) % cycle.length];
        });
        return;
      }

      const side = hoveredSide ?? 'left';
      const goPage = side === 'left' ? goLeftPage : goRightPage;
      const current = side === 'left' ? leftPage : rightPage;
      const total = side === 'left' ? leftTotal : rightTotal;

      switch (e.key) {
        case 'ArrowRight': case 'ArrowDown': case ' ':
          e.preventDefault(); goPage(current + 1); break;
        case 'ArrowLeft': case 'ArrowUp':
          e.preventDefault(); goPage(current - 1); break;
        case 'PageUp':
          e.preventDefault(); goPage(0); break;
        case 'PageDown':
          e.preventDefault(); goPage(total - 1); break;
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [hoveredSide, leftPage, rightPage, leftTotal, rightTotal, goLeftPage, goRightPage, onExit, onToggleSummary, stepDiff]);

  // Controls auto-hide
  const handleMouseMove = useCallback(() => {
    setShowControls(true);
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => setShowControls(false), 1500);
  }, []);

  // Scroll handler
  const handleWheel = useCallback((e: React.WheelEvent, side: 'left' | 'right') => {
    if (e.ctrlKey) {
      e.preventDefault();
      setZoom(z => e.deltaY < 0 ? Math.min(z + 0.25, 5) : Math.max(z - 0.25, 0.25));
      return;
    }
    const goPage = side === 'left' ? goLeftPage : goRightPage;
    const current = side === 'left' ? leftPage : rightPage;
    if (e.deltaY > 0) goPage(current + 1);
    else if (e.deltaY < 0) goPage(current - 1);
  }, [leftPage, rightPage, goLeftPage, goRightPage]);

  const getImageStyle = (): React.CSSProperties => {
    const base: React.CSSProperties = {
      display: 'block',
      transform: zoom !== 1 ? `scale(${zoom})` : undefined,
      transformOrigin: 'center center',
    };
    switch (fitMode) {
      case 'fit-width': return { ...base, width: '100%', height: 'auto' };
      case 'fit-height': return { ...base, width: 'auto', height: '100%' };
      case 'fit-page':
      default:
        // Fills the container in both axes + preserves aspect ratio. Replaces
        // maxWidth/maxHeight (which only constrains) so small images upscale to
        // fill instead of staying at intrinsic size. See matching change in
        // CbzViewer for context.
        return { ...base, width: '100%', height: '100%', objectFit: 'contain' as const };
    }
  };

  const bg = darkMode ? 'bg-black' : 'bg-zinc-200';
  const controlsBg = darkMode ? 'bg-zinc-900/80' : 'bg-white/80';
  const controlsText = darkMode ? 'text-zinc-300' : 'text-zinc-700';
  const btnBase = `px-2 py-1 rounded text-xs transition-colors ${darkMode ? 'hover:bg-zinc-700' : 'hover:bg-zinc-200'}`;
  const btnActive = darkMode ? 'bg-zinc-700' : 'bg-zinc-300';
  const sideBorder = darkMode ? 'border-zinc-700' : 'border-zinc-400';

  // What each page shows right now: Delete-hover red/green wins over the orange
  // difference marking; an extra page's partner side is faded.
  const markFor = (side: Side): Mark => {
    if (deleteHover) return deleteHover === side ? 'delete' : 'keep';
    if (currentDiff === null) return null;
    const d = diffs[currentDiff];
    if (d.kind === 'changed') return 'diff';
    const extraSide: Side = d.kind === 'onlyLeft' ? 'left' : 'right';
    return extraSide === side ? 'diff' : 'dim';
  };
  const tagFor = (side: Side): string | null => {
    if (currentDiff === null) return null;
    const d = diffs[currentDiff];
    if (d.kind === 'changed') return 'DIFFERS';
    if (d.kind === 'onlyLeft') return side === 'left' ? 'ONLY ON LEFT' : null;
    return side === 'right' ? 'ONLY ON RIGHT' : null;
  };
  const keepGreen = darkMode ? KEEP_GREEN_DARK : KEEP_GREEN_LIGHT;

  const renderSide = (
    images: string[], extractionId: string,
    page: number, total: number, side: Side,
  ) => {
    const mark = markFor(side);
    const tag = tagFor(side);
    const rect = rects[side];
    const ring = mark === 'delete' ? DELETE_RED : mark === 'keep' ? keepGreen : mark === 'diff' ? MARK_ORANGE : null;
    return (
      <div
        ref={boxRefs[side]}
        className={`h-full flex flex-col relative overflow-hidden min-h-0 ${side === 'left' ? `border-r ${sideBorder}` : ''}`}
        style={lockedSideWidth ? { width: lockedSideWidth, flexShrink: 0 } : { flex: 1 }}
        onMouseEnter={() => setHoveredSide(side)}
        onWheel={(e) => handleWheel(e, side)}
      >
        {/* Page counter — bottom, mirrored toward center; a difference on screen gets a tag */}
        <div className={`absolute bottom-3 z-10 px-3 py-1.5 rounded flex items-center gap-2 ${side === 'left' ? 'right-3 flex-row' : 'left-3 flex-row-reverse'} ${darkMode ? 'bg-black/60 text-zinc-200' : 'bg-white/60 text-zinc-700'}`}>
          {tag && (
            <span className="text-[10px] font-semibold tracking-[0.06em] rounded-full px-[7px] py-px"
              style={{ color: darkMode ? '#fbbf24' : '#b45309', border: `1px solid ${darkMode ? '#b45309' : '#f59e0b'}` }}>{tag}</span>
          )}
          <span className="text-sm font-medium tabular-nums">{page + 1} / {total}</span>
        </div>

        {/* Image */}
        <div className="flex-1 flex items-center justify-center overflow-hidden">
          {images.length > 0 && page < images.length && (
            <img
              ref={imgRefs[side]}
              key={`${extractionId}-${images[page]}`}
              src={imageUrl(extractionId, images[page])}
              alt={`Page ${page + 1}`}
              style={{ ...getImageStyle(), opacity: mark === 'dim' ? 0.35 : undefined }}
              draggable={false}
              onLoad={measure}
              onError={handleImgError}
            />
          )}
        </div>

        {/* Outline on the art's own edge (never over it) + faint X on the page about to be deleted */}
        {ring && rect && (
          <div className="absolute pointer-events-none z-[5]"
            style={{ ...rect, boxShadow: `0 0 0 3px ${ring}, 0 0 24px 6px ${ring}88` }}>
            {mark === 'delete' && (
              <svg width="100%" height="100%" viewBox="0 0 100 100" preserveAspectRatio="none" style={{ opacity: 0.35 }}>
                <line x1="0" y1="0" x2="100" y2="100" stroke={DELETE_RED} strokeWidth={6} vectorEffect="non-scaling-stroke" />
                <line x1="100" y1="0" x2="0" y2="100" stroke={DELETE_RED} strokeWidth={6} vectorEffect="non-scaling-stroke" />
              </svg>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      ref={containerRef}
      className={`h-full w-full ${bg} flex flex-col relative select-none`}
      onMouseMove={handleMouseMove}
      onMouseDown={(e) => { if (e.button === 1) { e.preventDefault(); toggleSync(); } }}
    >
      {/* Two-pane view */}
      <div className="flex-1 flex min-h-0">
        {renderSide(leftImages, leftExtractionId, leftPage, leftTotal, 'left')}
        {renderSide(rightImages, rightExtractionId, rightPage, rightTotal, 'right')}
      </div>

      <CompareSummary
        check={check}
        left={leftFacts}
        right={rightFacts}
        leftPageCount={leftTotal}
        rightPageCount={rightTotal}
        open={summaryOpen}
        darkMode={darkMode}
        onJump={jumpTo}
        diffs={diffs}
        currentDiff={currentDiff}
        onStep={stepDiff}
        onDelete={(side) => { setDeleteHover(null); (side === 'left' ? onDeleteLeft : onDeleteRight)?.(); }}
        deleteHover={deleteHover}
        onHoverDelete={setDeleteHover}
        leftName={leftName}
        rightName={rightName}
        offset={summaryOffset}
        onMoved={onSummaryMoved}
        onToggleOpen={onToggleSummary}
      />

      {/* Shared controls bar — absolute overlay, shows on mouse move */}
      <div className={`flex-shrink-0 ${controlsBg} ${controlsText}`}>
        {/* Filenames stacked — only with the pill; the full summary box shows them itself */}
        {!summaryOpen && (
          <div className="flex justify-center px-4 py-1">
            <div className={`text-left max-w-[70%] ${darkMode ? 'text-zinc-500' : 'text-zinc-500'}`}>
              <div className="text-[10px] leading-tight break-words">◀ {leftName}</div>
              <div className="text-[10px] leading-tight break-words">▶ {rightName}</div>
            </div>
          </div>
        )}
        {/* Controls row */}
        <div className="flex items-center justify-center gap-4 px-4 py-1.5">
          <button onClick={onSwap} className={btnBase} title="Swap sides">⇄ Swap</button>
          <button onClick={toggleSync} className={`${btnBase} ${synced ? btnActive : ''}`} title="Sync page navigation (middle-click anywhere)">
            {synced ? '🔗 Synced' : '🔓 Independent'}
          </button>
          <div className="flex gap-1">
            {([['fit-page', 'Fit'], ['fit-height', 'Height'], ['fit-width', 'Width']] as const).map(([mode, label]) => (
              <button key={mode} onClick={() => setFitMode(mode)} className={`${btnBase} ${fitMode === mode ? btnActive : ''}`}>{label}</button>
            ))}
          </div>
          <div className="flex items-center gap-1">
            <button onClick={() => setZoom(z => Math.max(z - 0.25, 0.25))} className={btnBase}>−</button>
            <span className="text-xs tabular-nums w-10 text-center">{Math.round(zoom * 100)}%</span>
            <button onClick={() => setZoom(z => Math.min(z + 0.25, 5))} className={btnBase}>+</button>
          </div>
          <button onClick={onToggleSummary} className={`${btnBase} ${summaryOpen ? btnActive : ''}`} title="Full summary or one-line pill (Tab)">Summary</button>
          <button onClick={onExit} className={`${btnBase} text-red-400`} title="Exit compare mode (Escape)">✕ Exit Compare</button>
        </div>
      </div>
    </div>
  );
}
