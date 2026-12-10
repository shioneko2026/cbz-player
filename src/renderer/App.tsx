import React, { useEffect, useState, useCallback, useRef, useMemo, useLayoutEffect } from 'react';
import { FileInfo } from './lib/types';
import { mirrorState, pairOnScreen, type SideFacts, type CheckState } from './lib/compare-logic';
import { useNavigation, pickNextIndexFiltered, computeActiveIndices } from './hooks/useNavigation';
import { useHotkeys, HotkeyAction } from './hooks/useHotkeys';
import { readSavedOffset, type Offset } from './lib/summary-position';
import { usePageCheck } from './hooks/usePageCheck';
import CbzViewer, { type ViewMode } from './components/CbzViewer';
import DeletePagePrompt, { type DeletePick } from './components/DeletePagePrompt';
import ShortcutsOverlay from './components/ShortcutsOverlay';
import CompareViewer from './components/CompareViewer';
import RepackViewer from './components/RepackViewer';
import PlaylistPanel from './components/PlaylistPanel';
import SettingsModal from './components/SettingsModal';

// ─── Electron API Type ─────────────────────────────────────────────────────────

declare global {
  interface Window {
    electronAPI: {
      getWindowType: () => Promise<'viewer' | 'playlist'>;
      onStateUpdate: (callback: (state: any) => void) => void;
      broadcastState: (state: any) => void;
      onHotkeyTriggered: (callback: (action: string) => void) => void;
      setViewerTheme: (dark: boolean) => void;
      onViewerThemeChanged: (callback: (dark: boolean) => void) => void;
      loadFolder: (folderPath: string) => Promise<{ files: FileInfo[]; sortDestination: string }>;
      loadPaths: (filePaths: string[]) => Promise<{ files: FileInfo[]; sortDestination: string | null }>;
      pickFolder: () => Promise<string | null>;
      getPathForFile: (file: File) => string;
      sortFile: (filePath: string, categoryId: string, sortDest: string) => Promise<{ success: boolean; isDupe?: boolean; destPath?: string; error?: string; action?: string; warning?: string }>;
      unsortFile: (currentPath: string, originalPath: string) => Promise<{ success: boolean; file?: FileInfo; error?: string }>;
      graduatePurge: (heldPath: string) => Promise<{ success: boolean; error?: string }>;
      renameFile: (oldPath: string, newName: string) => Promise<{ success: boolean; file: FileInfo | null; error: string | null }>;
      trashFiles: (paths: string[]) => Promise<{ path: string; success: boolean; error?: string }[]>;
      extractCbz: (cbzPath: string, slot?: string) => Promise<{ images: string[]; imageNames?: string[]; extractionId: string | null; topLevelFolder?: string; error: string | null }>;
      getCompareFacts: (slot: string, filePath: string) => Promise<SideFacts>;
      getComparePageBytes: (slot: string, index: number) => Promise<Uint8Array>;
      cleanupCbz: (slot?: string) => Promise<void>;
      onExtractionProgress: (callback: (progress: { percent: number; status: string; slot?: string }) => void) => void;
      repackCbz: (originalPath: string, slot: string, keepIndices: number[], renames: Record<string, string>, folderName?: string, newFileName?: string) => Promise<{ success: boolean; error?: string; newPath?: string }>;
      appendReadingLine: (sortDestination: string, line: unknown) => Promise<{ ok: boolean; error?: string }>;
      deletePages: (filePath: string, slot: string, deleteIndices: number[]) => Promise<{ success: boolean; error?: string; pagesLeft?: number; backedUp?: boolean }>;
      loadSettings: () => Promise<any>;
      saveSettings: (settings: any) => Promise<{ success: boolean }>;
      onMenuAction: (callback: (action: string) => void) => void;
      quitApp: (uiState?: any) => void;
      loadConfig: () => Promise<any>;
      saveUiState: (state: any) => void;
      reportUiState: (state: any) => void;
      setDockedMode: (docked: boolean) => void;
      toggleFullscreen: () => void;
      exitFullscreen: () => void;
      onDockedModeChanged: (callback: (docked: boolean) => void) => void;
      broadcastPlaylistState: (state: any) => void;
      onPlaylistStateUpdate: (callback: (state: any) => void) => void;
      sendPlaylistAction: (action: any) => void;
      onPlaylistAction: (callback: (action: any) => void) => void;
      onExplorerOpen: (callback: (payload: { files: FileInfo[]; mode: 'replace' | 'append'; sortDestination: string | null; startPath?: string | null }) => void) => void;
      onExplorerCompare: (callback: (payload: { left: FileInfo; right: FileInfo }) => void) => void;
      onExplorerRepack: (callback: (payload: { file: FileInfo }) => void) => void;
      getThumb: (fullPath: string) => Promise<{ status: 'ready'; url: string } | { status: 'failed'; reason: string }>;
      cancelThumb: (fullPath: string) => void;
      onThumbReady: (callback: (payload: { fullPath: string; url?: string; failed?: boolean; reason?: string }) => void) => void;
      onThumbCacheCleared: (callback: () => void) => void;
      onThumbConvertRequest: (callback: (payload: { id: number; data: Uint8Array; mime: string }) => void) => void;
      sendThumbConverted: (id: number, data: Uint8Array | null) => void;
      clearThumbCache: () => Promise<{ fileCount: number; totalBytes: number }>;
      getThumbCacheStats: () => Promise<{ fileCount: number; totalBytes: number }>;
    };
  }
}

// ─── Drop Zone Hook ────────────────────────────────────────────────────────────

function useDropZone(onFilesLoaded: (files: FileInfo[], sortDest: string | null) => void) {
  const [dragging, setDragging] = useState(false);
  const [el, setEl] = useState<HTMLDivElement | null>(null);

  // Callback ref — re-runs when the DOM element attaches/detaches
  const containerRef = useCallback((node: HTMLDivElement | null) => {
    setEl(node);
  }, []);

  useEffect(() => {
    if (!el) return;
    let dragCounter = 0;

    const handleDragEnter = (e: globalThis.DragEvent) => { e.preventDefault(); dragCounter++; setDragging(true); };
    const handleDragOver = (e: globalThis.DragEvent) => { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'; };
    const handleDragLeave = (e: globalThis.DragEvent) => { e.preventDefault(); dragCounter--; if (dragCounter <= 0) { dragCounter = 0; setDragging(false); } };
    const handleDrop = async (e: globalThis.DragEvent) => {
      e.preventDefault(); dragCounter = 0; setDragging(false);
      if (!window.electronAPI || !e.dataTransfer) return;
      const items = e.dataTransfer.files;
      if (!items || items.length === 0) return;
      const paths: string[] = [];
      for (let i = 0; i < items.length; i++) { const p = window.electronAPI.getPathForFile(items[i]); if (p) paths.push(p); }
      if (paths.length === 0) return;
      const isSingleNonCbz = paths.length === 1 && !paths[0].toLowerCase().endsWith('.cbz');
      if (isSingleNonCbz) {
        try { const r = await window.electronAPI.loadFolder(paths[0]); if (r.files.length > 0) { onFilesLoaded(r.files, r.sortDestination); return; } } catch {}
      }
      const r = await window.electronAPI.loadPaths(paths);
      if (r.files.length > 0) onFilesLoaded(r.files, r.sortDestination);
    };

    el.addEventListener('dragenter', handleDragEnter);
    el.addEventListener('dragover', handleDragOver);
    el.addEventListener('dragleave', handleDragLeave);
    el.addEventListener('drop', handleDrop);
    return () => { el.removeEventListener('dragenter', handleDragEnter); el.removeEventListener('dragover', handleDragOver); el.removeEventListener('dragleave', handleDragLeave); el.removeEventListener('drop', handleDrop); };
  }, [el, onFilesLoaded]);

  return { dragging, containerRef };
}

// ─── Shared playlist state hook ────────────────────────────────────────────────

interface LogEntry {
  time: string;
  text: string;
  color: string;
  emoji: string;
}

interface SessionStats {
  opened: number;
  skipped: number;
  kept: number;
  purged: number;
  fixed: number;
  translated: number;
  inquired: number;
  unreadable: number;
}

// The six sort outcomes — the counters that get a "pages read" figure too.
type SortStatKey = 'kept' | 'purged' | 'fixed' | 'translated' | 'inquired' | 'unreadable';
type PageStats = Record<SortStatKey, number>;
const EMPTY_PAGE_STATS: PageStats = { kept: 0, purged: 0, fixed: 0, translated: 0, inquired: 0, unreadable: 0 };
// Decision names in the monthly reading log — spelled as the session log's rows.
const READING_LOG_LABEL: Record<SortStatKey, string> = { kept: 'Keep', purged: 'Purge', fixed: 'To Fix', translated: 'Translate', inquired: 'Inquire', unreadable: 'Unreadable' };

// Snapshot of the most recent move-style sort, so Ctrl+Z (or the Undo button)
// can reverse it. Single-level — overwritten on each sort, cleared on undo,
// and cleared on purge (which is intentionally not undoable here).
interface UndoSnapshot {
  originalPath: string;
  destPath: string;
  originalIndex: number;
  originalFile: FileInfo;
  categoryId: string;
  statKey: SortStatKey;
  label: string;
  // Pages of this file shown on screen before it was sorted. Undo takes them
  // back off the total and hands them back to the file, so re-sorting it
  // counts them again rather than starting from zero.
  pagesSeen: Set<number>;
}

interface CategoryConfig {
  id: string;
  label: string;
  folderName: string;
  hotkey: string;
  color: string;
  parentCategory?: string;
  dupeFolderName?: string;
  isPurge?: boolean;
}

const DEFAULT_CATEGORIES: CategoryConfig[] = [
  { id: 'keep', label: 'Keep', folderName: '[00-Keep]', hotkey: 'k', color: 'emerald', dupeFolderName: '[Keep Dupes]' },
  { id: 'purge', label: 'Purge', folderName: '', hotkey: 'p', color: 'red', isPurge: true },
  { id: 'fix', label: 'To Fix', folderName: '[Needs Fixing]', hotkey: 'f', color: 'amber', dupeFolderName: '[Fix Dupes]' },
  { id: 'translate', label: 'Translate', folderName: '[To Be Translated OG]', hotkey: 't', color: 'sky', dupeFolderName: '[To Be TL Dupes]' },
  { id: 'inquire', label: 'Inquire', folderName: '[00-Inquire]', hotkey: 'i', color: 'purple', parentCategory: 'keep' },
  { id: 'unreadable', label: 'Unreadable', folderName: '[File Name Too Long]', hotkey: 'u', color: 'rose' },
];

function usePlaylistState() {
  const [files, setFiles] = useState<FileInfo[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [sessionStartTime] = useState(() => Date.now());
  const [stats, setStats] = useState<SessionStats>({ opened: 0, skipped: 0, kept: 0, purged: 0, fixed: 0, translated: 0, inquired: 0, unreadable: 0 });
  const [pageStats, setPageStats] = useState<PageStats>(EMPTY_PAGE_STATS);
  // Pages shown on screen this session, per file path. A file's pages are
  // added to pageStats only when it is sorted — so files opened and skipped
  // never count. Plain ref: it changes on every page turn and nothing renders
  // from it.
  const pagesSeenRef = useRef<Map<string, Set<number>>>(new Map());
  const [logEntries, setLogEntries] = useState<LogEntry[]>([]);
  const [categories, setCategories] = useState<CategoryConfig[]>(DEFAULT_CATEGORIES);
  const [sortDestination, setSortDestination] = useState<string | null>(null);
  const [shuffleEnabled, setShuffleEnabled] = useState(false);
  const [skipViewedEnabled, setSkipViewedEnabled] = useState(false);
  // Playlist search. Transient by design — never persisted, so it always starts
  // empty on launch (same policy as Immerse). `files` is NEVER filtered: the
  // playlist keeps every file and the search only narrows which POSITIONS are
  // currently selectable, so rename/undo/compare/repack keep working on real
  // indices and clearing the box restores the full list for free.
  const [searchQuery, setSearchQuery] = useState('');
  const [writeLogsEnabled, setWriteLogsEnabled] = useState(false);
  const [minLogSessionMinutes, setMinLogSessionMinutes] = useState(5);
  const [globalHotkeys, setGlobalHotkeys] = useState(false);
  const [viewedPaths, setViewedPaths] = useState<Set<string>>(new Set());
  const [paneDark, setPaneDark] = useState(true);
  const [viewerDark, setViewerDark] = useState(true);
  const [isDocked, setIsDocked] = useState(false);
  // Immerse mode is per-session — never persisted, always initializes to false.
  // Toggle is grayed out when !isDocked; detaching auto-disables it (main
  // process both tears down blackouts and broadcasts immerse:changed=false).
  const [immerseEnabled, setImmerseEnabledState] = useState(false);
  // Thumb List is a remembered view preference (unlike Immerse, which is a
  // per-session reading mode). Persisted on change so it survives any exit
  // route, including the window X — see the persistence-routes gotcha.
  const [thumbListEnabled, setThumbListEnabledState] = useState(false);
  const [compareSummaryOpen, setCompareSummaryOpenState] = useState(true);
  const [compareSummaryOffset, setCompareSummaryOffsetState] = useState<Offset>({ x: 0, y: 0 });
  const [thumbLayout, setThumbLayoutState] = useState<'small' | 'large' | 'cover'>('small');
  const [renamingIndex, setRenamingIndex] = useState<number | null>(null);
  const currentIndexRef = useRef(0);
  useEffect(() => { currentIndexRef.current = currentIndex; }, [currentIndex]);

  // Mirror Shuffle / Skip-Viewed / the viewed set into refs so handleSort can
  // read LIVE values without taking them as deps. Same reasoning as the refs
  // beside navigateFile in App(): viewedPaths changes on every navigation, and
  // handleSort sits in the global hotkey dispatcher's dep list — depending on it
  // directly would re-subscribe the keydown listener on every single file move.
  const shuffleRef = useRef(shuffleEnabled);
  const skipViewedRef = useRef(skipViewedEnabled);
  const viewedPathsRef = useRef(viewedPaths);
  const searchQueryRef = useRef(searchQuery);
  useEffect(() => { shuffleRef.current = shuffleEnabled; }, [shuffleEnabled]);
  useEffect(() => { skipViewedRef.current = skipViewedEnabled; }, [skipViewedEnabled]);
  useEffect(() => { viewedPathsRef.current = viewedPaths; }, [viewedPaths]);
  useEffect(() => { searchQueryRef.current = searchQuery; }, [searchQuery]);

  // Which playlist positions the search currently matches; null = no search.
  // Derived, never stored — so a sort, rename, F5 or drop can't leave it stale.
  const activeIndices = useMemo(
    () => computeActiveIndices(files, searchQuery),
    [files, searchQuery],
  );

  // Compare mode
  const [compareMode, setCompareMode] = useState(false);
  const [compareFileIndex, setCompareFileIndex] = useState<number | null>(null);
  const [compareLeftIndex, setCompareLeftIndex] = useState<number | null>(null); // For pick-two mode
  const [comparePickMode, setComparePickMode] = useState(false); // Pick one (compare with current)
  const [comparePickTwoMode, setComparePickTwoMode] = useState(false); // Pick two files
  // (Previously had `adhocCompareLeft/Right` state for Explorer-launched compare
  // that bypassed the playlist. Removed in Phase 11 follow-up — user wanted the
  // Compare-from-Explorer files to actually land in the playlist so rename and
  // repack are accessible. enterAdhocCompare now appends to the playlist first,
  // then uses the regular playlist-based compare path.)

  const startRenaming = useCallback(() => {
    setRenamingIndex(currentIndexRef.current);
  }, []);

  const [configLoaded, setConfigLoaded] = useState(false);

  // Load saved config on mount
  useEffect(() => {
    if (!window.electronAPI) { setConfigLoaded(true); return; }
    window.electronAPI.loadConfig().then((cfg: any) => {
      if (cfg.paneDark !== undefined) setPaneDark(cfg.paneDark);
      if (cfg.viewerDark !== undefined) setViewerDark(cfg.viewerDark);
      if (cfg.isDocked !== undefined) setIsDocked(cfg.isDocked);
      if (cfg.categories?.length > 0) setCategories(cfg.categories);
      if (cfg.writeLogsEnabled !== undefined) setWriteLogsEnabled(cfg.writeLogsEnabled);
      if (cfg.minLogSessionMinutes !== undefined) setMinLogSessionMinutes(cfg.minLogSessionMinutes);
      if (cfg.thumbListEnabled !== undefined) setThumbListEnabledState(cfg.thumbListEnabled);
      if (cfg.compareSummaryOpen !== undefined) setCompareSummaryOpenState(cfg.compareSummaryOpen);
      {
        const saved = readSavedOffset(cfg.compareSummaryOffset);
        setCompareSummaryOffsetState(saved.offset);
        if (saved.problem) addLog('Compare summary position in settings was unreadable; it starts at its home spot.', 'text-amber-400', '⚠️');
      }
      if (cfg.thumbLayout) setThumbLayoutState(cfg.thumbLayout);
      setConfigLoaded(true);
    });
  }, []);

  // NOTE: the persist-on-change wrappers that lived here were for the
  // double-space settings, removed in session 15 along with the gesture. The
  // ROUTE they used is still the right one for any new discrete toggle:
  // saveUiState → config:save-ui → saveConfig (a merging write), which survives
  // closing the app with the window X / Alt+F4. See Architecture.md's
  // "Window State Persistence" table for when to use it vs. reportUiState.
  //
  // Thumb List uses exactly that route: a discrete, low-frequency toggle whose
  // value must not be lost on an X-close.
  const setThumbListEnabled = useCallback((v: boolean) => {
    setThumbListEnabledState(v);
    window.electronAPI?.saveUiState?.({ thumbListEnabled: v });
  }, []);
  // Compare 2 summary full/pill: same route as Thumb List (survives an X-close).
  // No side effect inside a setState updater: Strict Mode runs updaters twice.
  const toggleCompareSummary = useCallback(() => {
    const next = !compareSummaryOpen;
    setCompareSummaryOpenState(next);
    window.electronAPI?.saveUiState?.({ compareSummaryOpen: next });
  }, [compareSummaryOpen]);
  // Compare 2 summary position: saved once per drag (on drop), same route as the toggle.
  const moveCompareSummary = useCallback((o: Offset) => {
    setCompareSummaryOffsetState(o);
    window.electronAPI?.saveUiState?.({ compareSummaryOffset: o });
  }, []);
  const setThumbLayout = useCallback((v: 'small' | 'large' | 'cover') => {
    setThumbLayoutState(v);
    window.electronAPI?.saveUiState?.({ thumbLayout: v });
  }, []);

  const broadcast = useCallback((idx: number) => {
    window.electronAPI?.broadcastState({ currentIndex: idx });
  }, []);
  const addViewed = useCallback((path: string) => { setViewedPaths(prev => new Set(prev).add(path)); }, []);
  const resetViewed = useCallback(() => { setViewedPaths(new Set()); }, []);

  const addLog = useCallback((text: string, color: string, emoji: string) => {
    const now = new Date();
    const time = now.toLocaleTimeString('en-US', { hour12: false });
    setLogEntries(prev => [...prev, { time, text, color, emoji }].slice(-500));
  }, []);

  const incrementStat = useCallback((key: keyof SessionStats) => {
    setStats(prev => ({ ...prev, [key]: prev[key] + 1 }));
  }, []);

  const recordPagesShown = useCallback((path: string, pages: number[]) => {
    let seen = pagesSeenRef.current.get(path);
    if (!seen) { seen = new Set(); pagesSeenRef.current.set(path, seen); }
    for (const p of pages) seen.add(p);
  }, []);

  // ─── Per-comic reading log (monthly "Reading yyyy-mm.txt") ─────────────────
  // For each file: its total pages (set when its unpack lands) and the time
  // it has been the file on screen. Time runs from when the file is shown
  // until another file is shown or it is sorted — breaks included, which the
  // log file's header says. Refs only: nothing renders from these.
  const pageTotalsRef = useRef<Map<string, number>>(new Map());
  const timeOnRef = useRef<Map<string, number>>(new Map());
  const activeComicRef = useRef<{ path: string; since: number } | null>(null);
  // The latest sort's line is HELD until the next sort (or quit): it is the
  // only sort Undo can still reverse, and an undone sort must leave no line.
  type PendingReading = { sortDestination: string; path: string; line: { sortedAt: number; decision: string; pagesRead: number; totalPages: number; msOnComic: number; fileName: string } };
  const pendingReadingRef = useRef<PendingReading | null>(null);

  const timeOnSoFar = (path: string): number => {
    const a = activeComicRef.current;
    return (timeOnRef.current.get(path) ?? 0) + (a && a.path === path ? Date.now() - a.since : 0);
  };

  /** A file's pages just landed on screen (new file, or the same file reloaded). */
  const markFileShown = useCallback((path: string, totalPages: number) => {
    pageTotalsRef.current.set(path, totalPages);
    const a = activeComicRef.current;
    if (a && a.path === path) return; // reload of the same file: keep the clock running
    if (a) timeOnRef.current.set(a.path, (timeOnRef.current.get(a.path) ?? 0) + (Date.now() - a.since));
    activeComicRef.current = { path, since: Date.now() };
  }, []);

  /** Hand the held line to the quit payload (and forget it). */
  const takePendingReadingLine = useCallback(() => {
    const p = pendingReadingRef.current;
    pendingReadingRef.current = null;
    return p ? { sortDestination: p.sortDestination, line: p.line } : undefined;
  }, []);

  // A rename or a repack that renames changes the path the pages are filed
  // under; carry them over or they'd be lost at sort time. Same for the
  // reading-log page total and time on screen.
  const movePagesSeen = useCallback((oldPath: string, newPath: string) => {
    if (oldPath === newPath) return;
    const seen = pagesSeenRef.current.get(oldPath);
    if (seen) {
      pagesSeenRef.current.delete(oldPath);
      pagesSeenRef.current.set(newPath, seen);
    }
    const total = pageTotalsRef.current.get(oldPath);
    if (total !== undefined) { pageTotalsRef.current.delete(oldPath); pageTotalsRef.current.set(newPath, total); }
    const t = timeOnRef.current.get(oldPath);
    if (t !== undefined) { timeOnRef.current.delete(oldPath); timeOnRef.current.set(newPath, t); }
    if (activeComicRef.current?.path === oldPath) activeComicRef.current = { ...activeComicRef.current, path: newPath };
  }, []);

  // Pages were deleted from a file: later pages move down to fill the gap, so
  // renumber what was seen. A deleted page that had already been read still
  // counts as read — it is kept under a negative placeholder number, which
  // no real page can have, so the count (the set's size) stays right.
  const remapPagesAfterDelete = useCallback((path: string, deleted: number[]) => {
    const seen = pagesSeenRef.current.get(path);
    if (!seen || deleted.length === 0) return;
    const gone = [...deleted].sort((a, b) => a - b);
    let placeholder = Math.min(0, ...seen) - 1;
    const next = new Set<number>();
    for (const p of seen) {
      if (p < 0) { next.add(p); continue; }
      if (gone.includes(p)) { next.add(placeholder--); continue; }
      next.add(p - gone.filter(g => g < p).length);
    }
    pagesSeenRef.current.set(path, next);
  }, []);

  const clearLog = useCallback(() => { setLogEntries([]); }, []);

  const { navigate, jumpTo } = useNavigation({
    files, activeIndices, currentIndex, shuffleEnabled, skipViewedEnabled, viewedPaths,
    setCurrentIndex, addViewed, resetViewed, broadcast,
  });

  const handleViewerTheme = useCallback((dark: boolean) => {
    setViewerDark(dark);
    window.electronAPI?.setViewerTheme(dark);
  }, []);

  // The file a page delete is rewriting right now (null when none). Sorting,
  // renaming or recycling it mid-rewrite could leave a half-written file, so
  // those wait until the rewrite is done (a few seconds).
  const busyFileRef = useRef<string | null>(null);
  const setBusyFile = useCallback((path: string | null) => { busyFileRef.current = path; }, []);
  const refuseIfBusy = useCallback((path: string): boolean => {
    const busy = busyFileRef.current;
    if (!busy || busy.toLowerCase() !== path.toLowerCase()) return false;
    const name = path.split(/[\\/]/).pop() ?? path;
    addLog(`Wait a moment — a page is still being deleted from ${name}`, 'text-amber-400', '⚠️');
    return true;
  }, [addLog]);

  const handleRename = useCallback(async (oldPath: string, newName: string) => {
    if (!window.electronAPI) return;
    if (refuseIfBusy(oldPath)) return;
    const result = await window.electronAPI.renameFile(oldPath, newName);
    if (result.success && result.file) {
      movePagesSeen(oldPath, result.file.fullPath);
      setFiles(prev => {
        const updated = prev.map(f => f.fullPath === oldPath ? result.file! : f);
        return updated;
      });
      // Broadcast updated file list
      setFiles(prev => {
        window.electronAPI?.broadcastState({ files: prev });
        return prev;
      });
    } else if (result.error) {
      alert(`Rename failed: ${result.error}`);
    }
  }, [refuseIfBusy]);

  // Sort action: move/purge current file, remove from playlist, advance to next
  const [isProcessing, setIsProcessing] = useState(false);
  // Single-level undo snapshot — populated after each successful move-style sort,
  // cleared after undo, cleared on purge (purges aren't undoable here).
  const [lastUndo, setLastUndo] = useState<UndoSnapshot | null>(null);

  const handleSort = useCallback(async (categoryId: string) => {
    if (!window.electronAPI || isProcessing) return;
    if (files.length === 0 || !sortDestination) return;

    const file = files[currentIndexRef.current];
    if (!file) return;
    if (refuseIfBusy(file.fullPath)) return;

    setIsProcessing(true);

    try {
      const result = await window.electronAPI.sortFile(file.fullPath, categoryId, sortDestination);
      if (!result.success) {
        addLog(`Failed: ${file.name} — ${result.error}`, 'text-red-400', '❌');
        alert(`Sort failed: ${result.error}`);
        setIsProcessing(false);
        return;
      }

      // Log and update stats
      const logMap: Record<string, { color: string; emoji: string; stat: SortStatKey; label: string }> = {
        keep:       { color: 'text-emerald-400', emoji: '✅', stat: 'kept', label: 'Kept' },
        purge:      { color: 'text-red-400',     emoji: '❌', stat: 'purged', label: 'Purged' },
        fix:        { color: 'text-amber-400',   emoji: '🔧', stat: 'fixed', label: 'To Fix' },
        translate:  { color: 'text-sky-400',     emoji: '📖', stat: 'translated', label: 'To TL' },
        inquire:    { color: 'text-purple-400',  emoji: '🔍', stat: 'inquired', label: 'Inquire' },
        unreadable: { color: 'text-rose-400',    emoji: '⚠️', stat: 'unreadable', label: 'Unreadable' },
      };
      const info = logMap[categoryId];
      const pagesSeen = pagesSeenRef.current.get(file.fullPath) ?? new Set<number>();
      pagesSeenRef.current.delete(file.fullPath);
      if (info) {
        const pos = `[${currentIndexRef.current + 1}/${files.length}]`;
        addLog(`${pos} ${info.label}: ${file.name}${result.isDupe ? ' (dupe)' : ''}`, info.color, info.emoji);
        incrementStat(info.stat);
        setPageStats(prev => ({ ...prev, [info.stat]: prev[info.stat] + pagesSeen.size }));
      }
      // The sort succeeded but took a degraded path (e.g. purge couldn't use
      // the instant same-drive holding folder) — say so rather than hide it.
      if (result.warning) addLog(result.warning, 'text-amber-400', '⚠️');

      // Reading log: write the previous sort's held line (it can no longer be
      // undone), then hold this one. Only when "write logs" is on.
      const msOnComic = timeOnSoFar(file.fullPath);
      const totalPages = pageTotalsRef.current.get(file.fullPath) ?? 0;
      timeOnRef.current.delete(file.fullPath);
      pageTotalsRef.current.delete(file.fullPath);
      if (activeComicRef.current?.path === file.fullPath) activeComicRef.current = null;
      const prevHeld = pendingReadingRef.current;
      pendingReadingRef.current = null;
      // Logging switched off since that sort: drop the held line, don't write it.
      if (prevHeld && writeLogsEnabled) {
        window.electronAPI.appendReadingLine(prevHeld.sortDestination, prevHeld.line).then(r => {
          if (!r?.ok) addLog(`Couldn't write the reading log for ${prevHeld.line.fileName} — ${r?.error ?? 'unknown error'}`, 'text-red-400', '❌');
        });
      }
      if (writeLogsEnabled && info) {
        pendingReadingRef.current = {
          sortDestination,
          path: file.fullPath,
          line: {
            sortedAt: Date.now(),
            decision: READING_LOG_LABEL[info.stat],
            // Deleted-but-read pages are kept in the seen set, so cap at the
            // current total to keep "read/total" sensible.
            pagesRead: totalPages > 0 ? Math.min(pagesSeen.size, totalPages) : pagesSeen.size,
            totalPages,
            msOnComic,
            fileName: file.name,
          },
        };
      }

      // Single-level undo: setting a new snapshot loses the previous one.
      // If the previous one was a purge (file lives in the holding folder),
      // graduate it to the real Windows Recycle Bin first so the user can
      // still recover it via Windows even though it's no longer undoable
      // in-app. Fire-and-forget — graduation failure isn't worth blocking
      // the new sort; the next startup sweep will catch any stragglers.
      if (lastUndo && lastUndo.categoryId === 'purge') {
        window.electronAPI?.graduatePurge?.(lastUndo.destPath).catch(() => {});
      }

      // Capture undo snapshot for both move-style sorts AND purge. For purge
      // the destPath is inside our holding folder (see file:sort backend);
      // unsortFile handles either case transparently.
      if ((result.action === 'move' || result.action === 'purge') && result.destPath && info) {
        setLastUndo({
          originalPath: file.fullPath,
          destPath: result.destPath,
          originalIndex: currentIndexRef.current,
          originalFile: file,
          categoryId,
          statKey: info.stat,
          label: info.label,
          pagesSeen,
        });
      } else {
        setLastUndo(null);
      }

      // Remove from playlist and advance.
      //
      // The advance goes through the SHARED pickNextIndex so Shuffle and
      // Skip-Viewed apply here exactly as they do to N / prev / random. This
      // used to just hold the same index positionally — which, because the
      // sorted file has been filtered out, silently meant "sequential next" and
      // ignored both toggles (user-reported: with Shuffle on, Keep still walked
      // the playlist in order).
      //
      // Computed OUTSIDE the setFiles updater deliberately: React Strict Mode
      // double-invokes updater callbacks, so rolling the shuffle dice in there
      // would produce two different indices and broadcast two different files.
      // While a search is active the advance stays inside the matches. Note the
      // active set is recomputed against `updated`, NOT the memoized one: that
      // was derived from the pre-removal list, and removing a file shifts every
      // index after it.
      const idx = currentIndexRef.current;
      const updated = files.filter(f => f.fullPath !== file.fullPath);
      const newIdx = pickNextIndexFiltered({
        action: 'after-remove',
        files: updated,
        activeIndices: computeActiveIndices(updated, searchQueryRef.current),
        currentIndex: idx,
        shuffleEnabled: shuffleRef.current,
        skipViewedEnabled: skipViewedRef.current,
        viewedPaths: viewedPathsRef.current,
        resetViewed,
      }) ?? 0;

      setFiles(updated);
      setCurrentIndex(newIdx);
      currentIndexRef.current = newIdx;
      // Broadcast so viewer extracts next file and detached playlist updates.
      // NB: this broadcast echoes back to THIS window (sendToAll has no sender
      // exclusion), and onStateUpdate is what actually calls doExtract AND marks
      // the landed file viewed — handleSort deliberately does neither itself.
      // If the deferred self-echo fix in HANDOFF §6 is ever applied, BOTH of
      // those have to be re-homed here or sorting stops loading the next file.
      window.electronAPI?.broadcastState({ files: updated, currentIndex: newIdx });
    } finally {
      setIsProcessing(false);
    }
    // Shuffle / Skip-Viewed / viewedPaths are read from refs above, NOT deps —
    // see the ref-mirror comment near currentIndexRef. resetViewed is a stable
    // useCallback([]) identity so it costs nothing here.
  }, [files, sortDestination, isProcessing, lastUndo, resetViewed, refuseIfBusy, writeLogsEnabled]);

  // Reverse the most recent move-style sort. Moves the file from its sort
  // destination back to its original folder, re-inserts it into the playlist
  // at its original index, and jumps the cursor to it so the user can
  // immediately act (rename, compare, etc.) — which is the whole point of
  // wanting it back. Fails loud on filesystem conflicts (something already at
  // the original path, file no longer at the destination) per the global
  // fail-loud principle: silent recovery here could lose user data.
  const handleUndo = useCallback(async () => {
    if (!window.electronAPI || !lastUndo || isProcessing) return;
    setIsProcessing(true);
    try {
      const result = await window.electronAPI.unsortFile(lastUndo.destPath, lastUndo.originalPath);
      if (!result.success || !result.file) {
        addLog(`Undo failed: ${lastUndo.originalFile.name} — ${result.error ?? 'unknown error'}`, 'text-red-400', '❌');
        alert(`Undo failed: ${result.error ?? 'unknown error'}`);
        return;
      }

      // Re-insert at original index, clamped to current list bounds (the
      // playlist may have shrunk via other actions since the sort).
      const restored = result.file;
      const snapshot = lastUndo;
      setFiles(prev => {
        const insertAt = Math.min(snapshot.originalIndex, prev.length);
        const updated = [...prev.slice(0, insertAt), restored, ...prev.slice(insertAt)];
        setCurrentIndex(insertAt);
        currentIndexRef.current = insertAt;
        window.electronAPI?.broadcastState({ files: updated, currentIndex: insertAt });
        return updated;
      });

      // Reverse the stat increment so totals stay honest.
      setStats(prev => ({ ...prev, [snapshot.statKey]: Math.max(0, prev[snapshot.statKey] - 1) }));
      setPageStats(prev => ({ ...prev, [snapshot.statKey]: Math.max(0, prev[snapshot.statKey] - snapshot.pagesSeen.size) }));
      if (snapshot.pagesSeen.size > 0) pagesSeenRef.current.set(restored.fullPath, snapshot.pagesSeen);
      // Undone sort: its held reading-log line is dropped (never written), and
      // the time already spent on the comic is handed back so a later sort
      // of it logs the whole time.
      const held = pendingReadingRef.current;
      if (held && held.path === snapshot.originalPath) {
        pendingReadingRef.current = null;
        timeOnRef.current.set(restored.fullPath, held.line.msOnComic);
        if (held.line.totalPages > 0) pageTotalsRef.current.set(restored.fullPath, held.line.totalPages);
      }
      addLog(`↩️ Undone ${snapshot.label}: ${restored.name}`, 'text-zinc-300', '↩️');
      setLastUndo(null);
    } finally {
      setIsProcessing(false);
    }
  }, [lastUndo, isProcessing, addLog]);

  // After a list mutation, keep currentIndex pointing at the same file (or clamp if it was removed).
  const reconcileCurrentIndex = useCallback((prev: FileInfo[], updated: FileInfo[]): number => {
    const oldIdx = currentIndexRef.current;
    const oldFile = prev[oldIdx];
    if (oldFile) {
      const found = updated.findIndex(f => f.fullPath === oldFile.fullPath);
      if (found >= 0) return found;
    }
    if (updated.length === 0) return 0;
    return Math.min(oldIdx, updated.length - 1);
  }, []);

  const handleDeleteFiles = useCallback(async (paths: string[]): Promise<{ deleted: number; failed: number }> => {
    if (!window.electronAPI || paths.length === 0) return { deleted: 0, failed: 0 };
    if (paths.some(p => refuseIfBusy(p))) return { deleted: 0, failed: 0 };
    const results = await window.electronAPI.trashFiles(paths);
    const deleted = new Set(results.filter(r => r.success).map(r => r.path));
    const failed = results.filter(r => !r.success);

    // Fail-loud: surface every trash failure in the in-app log with basename + reason.
    // The renderer can't see file objects from the IPC result, so pull a basename
    // from the path itself — works regardless of whether the file is still in `files`.
    if (failed.length > 0) {
      const basename = (p: string) => p.split(/[\\/]/).pop() ?? p;
      for (const f of failed) {
        const reason = f.error ?? 'trash operation failed (path may be too long or file locked)';
        addLog(`Failed to delete ${basename(f.path)}: ${reason}`, 'text-red-400', '❌');
      }
    }

    if (deleted.size > 0) {
      setFiles(prev => {
        const updated = prev.filter(f => !deleted.has(f.fullPath));
        const newIdx = reconcileCurrentIndex(prev, updated);
        if (newIdx !== currentIndexRef.current) {
          setCurrentIndex(newIdx);
          currentIndexRef.current = newIdx;
        }
        window.electronAPI?.broadcastState({ files: updated, currentIndex: newIdx });
        return updated;
      });
    }

    return { deleted: deleted.size, failed: failed.length };
  }, [reconcileCurrentIndex, addLog, refuseIfBusy]);

  // F5 / Ctrl+R: re-scan the source folder for the current playlist. Picks up
  // external renames (e.g. user renamed a file via Everything while CBZ Player
  // was running), additions, and deletions. Preserves the currently-viewed
  // file's index by looking it up in the new list by full path; if the file
  // no longer exists (e.g. it was the one renamed), clamps the index to the
  // nearest valid position and the viewer auto-loads whatever's there.
  const refreshPlaylist = useCallback(async () => {
    if (!sortDestination || !window.electronAPI) {
      addLog('🔄 Refresh: no folder loaded to refresh from', 'text-zinc-500', '🔄');
      return;
    }
    try {
      const result = await window.electronAPI.loadFolder(sortDestination);
      const newFiles = result?.files ?? [];
      setFiles(prev => {
        const currentFile = prev[currentIndexRef.current];
        let newIdx = 0;
        if (currentFile) {
          const found = newFiles.findIndex(f => f.fullPath === currentFile.fullPath);
          newIdx = found >= 0
            ? found
            : Math.min(currentIndexRef.current, Math.max(0, newFiles.length - 1));
        }
        if (newIdx !== currentIndexRef.current) {
          setCurrentIndex(newIdx);
          currentIndexRef.current = newIdx;
        }
        window.electronAPI?.broadcastState({ files: newFiles, currentIndex: newIdx });
        return newFiles;
      });
      addLog(`🔄 Refreshed playlist: ${newFiles.length} file${newFiles.length === 1 ? '' : 's'}`, 'text-zinc-400', '🔄');
    } catch (err: any) {
      addLog(`🔄 Refresh failed: ${err?.message ?? 'unknown error'}`, 'text-red-400', '❌');
    }
  }, [sortDestination, addLog]);

  const handleRemoveFromPlaylist = useCallback((paths: string[]) => {
    const toRemove = new Set(paths);
    setFiles(prev => {
      const updated = prev.filter(f => !toRemove.has(f.fullPath));
      const newIdx = reconcileCurrentIndex(prev, updated);
      if (newIdx !== currentIndexRef.current) {
        setCurrentIndex(newIdx);
        currentIndexRef.current = newIdx;
      }
      window.electronAPI?.broadcastState({ files: updated, currentIndex: newIdx });
      return updated;
    });
  }, [reconcileCurrentIndex]);

  // Compare mode: compare a file with the current file
  const startCompareWithFile = useCallback((fileIndex: number) => {
    if (comparePickTwoMode) {
      if (compareLeftIndex === null) {
        setCompareLeftIndex(fileIndex);
      } else {
        // Can't compare a file with itself
        if (fileIndex === compareLeftIndex) return;
        // Keep compareLeftIndex set — renderer uses it as the "left" file in pick-two.
        // Do NOT mutate currentIndex — user expects it to point to their original
        // viewing position after compare exits.
        setCompareFileIndex(fileIndex);
        setCompareMode(true);
        setComparePickMode(false);
        setComparePickTwoMode(false);
      }
      return;
    }
    // Normal pick mode: can't compare current file with itself
    if (fileIndex === currentIndexRef.current) return;
    setCompareFileIndex(fileIndex);
    setCompareMode(true);
    setComparePickMode(false);
  }, [comparePickTwoMode, compareLeftIndex]);

  // Hotkey entry: go straight to "Pick with current" state. No-op if already
  // in any compare state (pick-one, pick-two, or active compare) so a repeated
  // keypress doesn't reset progress.
  const enterComparePickMode = useCallback(() => {
    if (compareMode || comparePickMode || comparePickTwoMode) return;
    setComparePickMode(true);
    setComparePickTwoMode(false);
    setCompareLeftIndex(null);
  }, [compareMode, comparePickMode, comparePickTwoMode]);

  // Cycle: Off → Pick with current → Pick two → Off
  const cycleComparePick = useCallback(() => {
    if (!comparePickMode && !comparePickTwoMode) {
      // Off → Pick with current
      setComparePickMode(true);
      setComparePickTwoMode(false);
      setCompareLeftIndex(null);
    } else if (comparePickMode && !comparePickTwoMode) {
      // Pick with current → Pick two
      setComparePickMode(false);
      setComparePickTwoMode(true);
      setCompareLeftIndex(null);
    } else {
      // Pick two → Off
      setComparePickMode(false);
      setComparePickTwoMode(false);
      setCompareLeftIndex(null);
    }
  }, [comparePickMode, comparePickTwoMode]);

  const cancelComparePick = useCallback(() => {
    setComparePickMode(false);
    setComparePickTwoMode(false);
    setCompareLeftIndex(null);
  }, []);

  // Enter compare with two files invoked from Explorer's "Compare in CBZ Player"
  // verb. Per user request (Phase 11 follow-up): both files get APPENDED to the
  // current playlist (deduped) so they're available for rename, repack, and
  // other playlist-bound actions after the user exits compare. Then we enter
  // the regular playlist-based compare using their indices.
  const enterAdhocCompare = useCallback((left: FileInfo, right: FileInfo) => {
    // Build the updated playlist by appending left and right if not already present.
    setFiles(prev => {
      const existing = new Set(prev.map(f => f.fullPath));
      const toAppend: FileInfo[] = [];
      if (!existing.has(left.fullPath)) toAppend.push(left);
      if (!existing.has(right.fullPath) && right.fullPath !== left.fullPath) toAppend.push(right);
      const updated = toAppend.length > 0 ? [...prev, ...toAppend] : prev;

      // Find each file's index in the now-updated playlist.
      const leftIdx = updated.findIndex(f => f.fullPath === left.fullPath);
      const rightIdx = updated.findIndex(f => f.fullPath === right.fullPath);
      if (leftIdx === -1 || rightIdx === -1) return prev; // shouldn't happen

      // Set the playlist-based compare indices and enter compare mode. Using
      // compareLeftIndex (pick-two semantic) so the cursor doesn't jump to
      // the left file's index — the user's currentIndex stays where it was.
      setCompareLeftIndex(leftIdx);
      setCompareFileIndex(rightIdx);
      setCompareMode(true);

      // Broadcast the new playlist so the detached window updates too.
      window.electronAPI?.broadcastState({ files: updated });
      return updated;
    });
  }, []);

  const exitCompare = useCallback(() => {
    setCompareMode(false);
    setCompareFileIndex(null);
    setComparePickMode(false);
    setComparePickTwoMode(false);
    setCompareLeftIndex(null);
    window.electronAPI?.cleanupCbz('compare-left');
    window.electronAPI?.cleanupCbz('compare-right');
  }, []);

  // Ctrl+Alt+S: physically reshuffle the playlist. Current file becomes index 0,
  // everything else Fisher-Yates-shuffled into indices 1..N. Viewed state is
  // keyed by fullPath so dimming carries across. Broadcast so the detached
  // playlist window updates too.
  //
  // Reads `files` + `currentIndex` directly from state rather than refs —
  // useNavigation.jumpTo only calls setCurrentIndex (no immediate ref sync),
  // so currentIndexRef lags by one render after a playlist click, which made
  // this function always pin files[0] instead of the actually-viewed file.
  const randomizePlaylist = useCallback(() => {
    if (files.length <= 1) return;
    const idx = currentIndex;
    const current = files[idx];
    const rest = files.filter((_, i) => i !== idx);
    // Fisher-Yates on the rest
    for (let i = rest.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [rest[i], rest[j]] = [rest[j], rest[i]];
    }
    const updated = current ? [current, ...rest] : rest;
    setFiles(updated);
    setCurrentIndex(0);
    currentIndexRef.current = 0;
    window.electronAPI?.broadcastState({ files: updated, currentIndex: 0 });
  }, [files, currentIndex]);

  const handleToggleDocked = useCallback(() => {
    const newDocked = !isDocked;
    setIsDocked(newDocked);
    window.electronAPI?.setDockedMode(newDocked);
  }, [isDocked]);

  // Immerse toggle setter — only effective while docked. Main process also
  // force-disables on detach (layout:set-docked handler calls setImmerseEnabled
  // false + broadcasts immerse:changed), so a stale `true` can't linger.
  const setImmerseEnabled = useCallback((enabled: boolean) => {
    if (enabled && !isDocked) return; // safety: don't enable while detached
    setImmerseEnabledState(enabled);
    (window.electronAPI as any)?.setImmerseEnabled?.(enabled);
  }, [isDocked]);

  // Listen for docked mode changes from other window
  useEffect(() => {
    if (!window.electronAPI) return;
    window.electronAPI.onDockedModeChanged((docked) => setIsDocked(docked));
  }, []);

  // Listen for immerse state broadcasts (fires when main force-disables on
  // detach so the renderer's toggle reflects reality).
  useEffect(() => {
    const api = window.electronAPI as any;
    if (!api?.onImmerseChanged) return;
    api.onImmerseChanged((enabled: boolean) => setImmerseEnabledState(enabled));
  }, []);

  return {
    files, setFiles, currentIndex, setCurrentIndex, sortDestination, setSortDestination,
    shuffleEnabled, setShuffleEnabled, skipViewedEnabled, setSkipViewedEnabled,
    searchQuery, setSearchQuery, activeIndices,
    globalHotkeys, setGlobalHotkeys, viewedPaths, setViewedPaths,
    paneDark, setPaneDark, viewerDark, setViewerDark, isDocked,
    immerseEnabled, setImmerseEnabled,
    thumbListEnabled, setThumbListEnabled, thumbLayout, setThumbLayout,
    compareSummaryOpen, toggleCompareSummary, compareSummaryOffset, moveCompareSummary,
    setThumbListEnabledState, setThumbLayoutState,
    renamingIndex, setRenamingIndex, startRenaming, handleRename,
    handleSort, isProcessing,
    lastUndo, handleUndo,
    handleDeleteFiles, handleRemoveFromPlaylist, refreshPlaylist,
    compareMode, compareFileIndex, comparePickMode, comparePickTwoMode, compareLeftIndex,
    enterAdhocCompare,
    startCompareWithFile, cycleComparePick, cancelComparePick, exitCompare, enterComparePickMode,
    randomizePlaylist,
    categories, setCategories,
    writeLogsEnabled, setWriteLogsEnabled,
    // Expose the persisting wrappers, not the raw setters — see the comment
    // beside their definitions. Every external caller must go through these.
    minLogSessionMinutes, setMinLogSessionMinutes,
    stats, logEntries, sessionStartTime, addLog, incrementStat, clearLog,
    pageStats, recordPagesShown, movePagesSeen, remapPagesAfterDelete, setBusyFile,
    markFileShown, takePendingReadingLine,
    navigate, jumpTo, handleViewerTheme, handleToggleDocked,
  };
}

// ─── Viewer Window ─────────────────────────────────────────────────────────────

/** What was on screen when Ctrl+Shift+X was pressed. */
type DeleteContext = { path: string; slot: string; viewMode: ViewMode; displayedPage: number; totalPages: number };

function ViewerWindow() {
  const [darkMode, setDarkMode] = useState(true);
  const [images, setImages] = useState<string[]>([]);
  const [imageNames, setImageNames] = useState<string[]>([]);
  const [topLevelFolder, setTopLevelFolder] = useState<string>('');
  const [extractionId, setExtractionId] = useState<string | null>(null);
  const [extractKey, setExtractKey] = useState(0);
  const [extracting, setExtracting] = useState(false);
  const [extractProgress, setExtractProgress] = useState({ percent: 0, status: '' });
  const [error, setError] = useState<string | null>(null);
  const extractionCounterRef = useRef(0);
  const lastLoggedOpenRef = useRef<string | null>(null);
  // The file the viewer most recently asked to unpack (in flight or done).
  // Every broadcastState echoes back to this window via state:update; without
  // this guard the echo unpacked the same file a second time, in parallel and
  // uncancellable — doubling the memory spike on large archives. Cleared when
  // an unpack fails so re-selecting that file still retries.
  const extractRequestedPathRef = useRef<string | null>(null);
  // The file whose pages the viewer is showing right now — set only when its
  // unpack lands, so page reports are never filed under a file still loading.
  const loadedPathRef = useRef<string | null>(null);
  // Delete page (Ctrl+Shift+X). viewRestore reopens the rewritten file at the
  // same spot and view mode instead of page 1 / single view; it applies only
  // to that file and is dropped as soon as another file is opened.
  const [deletePrompt, setDeletePrompt] = useState<DeleteContext & { leftIdx: number; rightIdx: number } | null>(null);
  const [deletingPage, setDeletingPage] = useState(false);
  const deletingPageRef = useRef(false);
  const [viewRestore, setViewRestore] = useState<{ path: string; viewMode: ViewMode; page: number } | null>(null);
  const [viewerNotice, setViewerNotice] = useState<string | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const showNotice = useCallback((text: string) => {
    setViewerNotice(text);
    if (noticeTimerRef.current) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setViewerNotice(null), 2500);
  }, []);
  const filesRef = useRef<FileInfo[]>([]);
  const indexRef = useRef<number>(0);

  const ps = usePlaylistState();

  // Compare mode extraction state
  const [compareLeftImages, setCompareLeftImages] = useState<string[]>([]);
  const [compareLeftId, setCompareLeftId] = useState('');
  const [compareRightImages, setCompareRightImages] = useState<string[]>([]);
  const [compareRightId, setCompareRightId] = useState('');
  const [compareSwapped, setCompareSwapped] = useState(false);
  // Which pair the compare slots hold once BOTH are extracted ('' while extracting).
  // The page check waits for this to match the pair on screen; otherwise, in the
  // render where a new pair is picked, the old pair's images are still loaded and
  // the check would start against slots that are about to be replaced.
  const [compareLoadedKey, setCompareLoadedKey] = useState('');

  // Start compare mode: extract both files from playlist indices. "Left" file
  // is compareLeftIndex when set (pick-two or Explorer-launched) or
  // currentIndex (pick-one). Reading from state, not refs — pick-two doesn't
  // sync ViewerWindow's indexRef.
  useEffect(() => {
    if (!ps.compareMode || ps.compareFileIndex === null || !window.electronAPI) return;

    const leftIdx = ps.compareLeftIndex ?? ps.currentIndex;
    const leftFile = ps.files[leftIdx] ?? null;
    const rightFile = ps.files[ps.compareFileIndex] ?? null;

    if (!leftFile || !rightFile) return;

    // Extract both sides sequentially to avoid race conditions
    setCompareLeftImages([]);
    setCompareRightImages([]);
    setCompareLeftId('');
    setCompareRightId('');
    setCompareSwapped(false);
    setCompareLoadedKey('');

    // cancelled is set by this effect's cleanup (leaving compare or a new pair), so a
    // superseded run stops writing images/keys. (Reading ps.compareMode here would see
    // the value captured when the run started — it never stopped an old run.)
    let cancelled = false;
    (async () => {
      try {
        const leftResult = await window.electronAPI.extractCbz(leftFile.fullPath, 'compare-left');
        if (cancelled) return;
        setCompareLeftImages(leftResult.images);
        setCompareLeftId(leftResult.extractionId ?? '');

        const rightResult = await window.electronAPI.extractCbz(rightFile.fullPath, 'compare-right');
        if (cancelled) return;
        setCompareRightImages(rightResult.images);
        setCompareRightId(rightResult.extractionId ?? '');
        if (rightResult.images.length > 0 && leftResult.images.length > 0) {
          setCompareLoadedKey(`${leftFile.fullPath}\n${rightFile.fullPath}`);
        }
      } catch (err) {
        console.error('Compare extraction failed:', err);
      }
    })();
    return () => { cancelled = true; };
  }, [ps.compareMode, ps.compareFileIndex, ps.compareLeftIndex]);

  const doExtract = useCallback((filePath: string) => {
    if (!filePath || !window.electronAPI) return;

    const myCounter = ++extractionCounterRef.current;
    const slot = `main-${myCounter}`;
    extractRequestedPathRef.current = filePath;
    setViewRestore(prev => (prev && prev.path !== filePath ? null : prev));

    setExtracting(true);
    setError(null);
    setImages([]);
    setExtractProgress({ percent: 0, status: 'Starting...' });

    // Clean up the previous extraction's slot asynchronously
    if (myCounter > 1) {
      window.electronAPI.cleanupCbz(`main-${myCounter - 1}`);
    }

    window.electronAPI.extractCbz(filePath, slot).then((result) => {
      if (extractionCounterRef.current !== myCounter) {
        window.electronAPI?.cleanupCbz(slot);
        return;
      }

      if (result.error) { extractRequestedPathRef.current = null; loadedPathRef.current = null; setError(result.error); setImages([]); setImageNames([]); setTopLevelFolder(''); setExtractionId(null); }
      else {
        loadedPathRef.current = filePath;
        ps.markFileShown(filePath, result.images.length);
        setImages(result.images);
        setImageNames(result.imageNames ?? []);
        setTopLevelFolder(result.topLevelFolder ?? '');
        setExtractionId(result.extractionId);
        setExtractKey(k => k + 1);
        // Log "Opened" — only once per file (prevent duplicates from broadcast echo)
        const file = filesRef.current[indexRef.current];
        if (file && lastLoggedOpenRef.current !== file.fullPath) {
          lastLoggedOpenRef.current = file.fullPath;
          const pos = `[${indexRef.current + 1}/${filesRef.current.length}]`;
          ps.addLog(`${pos} Opened: ${file.name}`, 'text-zinc-400', '📂');
          ps.incrementStat('opened');
        }
      }
      setExtracting(false);
    });
  }, []);

  useEffect(() => {
    if (!window.electronAPI) return;
    window.electronAPI.onViewerThemeChanged((dark) => setDarkMode(dark));
    window.electronAPI.onExtractionProgress((progress) => {
      // Only show progress for the current extraction slot
      const currentSlot = `main-${extractionCounterRef.current}`;
      if (!progress.slot || progress.slot === currentSlot) {
        // Only go forward — never show a lower percentage (prevents flickering)
        setExtractProgress(prev => ({
          percent: Math.max(prev.percent, progress.percent),
          status: progress.status,
        }));
      }
    });
    window.electronAPI.onMenuAction?.((action) => {
      switch (action) {
        case 'open-settings': setSettingsOpen(true); break;
        case 'fullscreen':
          window.electronAPI?.toggleFullscreen();
          break;
        case 'toggle-playlist':
          // handled via hotkeys
          break;
      }
    });
    window.electronAPI.onStateUpdate((state) => {
      if (state.files) { filesRef.current = state.files; ps.setFiles(state.files); }
      if (state.currentIndex !== undefined) { indexRef.current = state.currentIndex; ps.setCurrentIndex(state.currentIndex); }
      if (state.sortDestination !== undefined) ps.setSortDestination(state.sortDestination);
      const f = state.files ?? filesRef.current;
      const idx = state.currentIndex ?? indexRef.current;
      const file = f[idx];
      if (file) {
        ps.setViewedPaths(prev => new Set(prev).add(file.fullPath));
        // Skip the echo of our own broadcast: this file is already being shown
        // or unpacked. A genuinely different file (detached-playlist navigation,
        // sort/purge advancing) still unpacks here.
        if (extractRequestedPathRef.current !== file.fullPath) doExtract(file.fullPath);
      }
    });
  }, [doExtract]);

  /** After repack renames a CBZ on disk, swap its entry in the playlist so
   *  navigation, sort, and the viewer all keep pointing at the correct file. */
  const applyRepackRename = useCallback((oldPath: string, newPath: string) => {
    const basename = (p: string) => {
      const m = p.match(/[^\\/]+$/);
      return m ? m[0] : p;
    };
    const newName = basename(newPath);
    const patch = (list: FileInfo[]): FileInfo[] =>
      list.map(f => f.fullPath === oldPath ? { ...f, name: newName, fullPath: newPath } : f);
    ps.setFiles(prev => {
      const updated = patch(prev);
      window.electronAPI?.broadcastState({ files: updated });
      return updated;
    });
    filesRef.current = patch(filesRef.current);
    ps.movePagesSeen(oldPath, newPath);
  }, []);

  const handlePagesShown = useCallback((pages: number[]) => {
    const path = loadedPathRef.current;
    if (path) ps.recordPagesShown(path, pages);
  }, [ps.recordPagesShown]);

  // Mirror Shuffle / Skip-Viewed state into refs so navigateFile can read the
  // LIVE values without taking them as deps. viewedPaths changes on every
  // navigation, so depending on it directly would re-create navigateFile (and
  // therefore re-subscribe the global hotkey listener) on every single file move.
  const shuffleRef = useRef(ps.shuffleEnabled);
  const skipViewedRef = useRef(ps.skipViewedEnabled);
  const viewedPathsRef = useRef(ps.viewedPaths);
  const searchQueryRef = useRef(ps.searchQuery);
  // Ctrl+F focus target for the docked panel's search box.
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => { shuffleRef.current = ps.shuffleEnabled; }, [ps.shuffleEnabled]);
  useEffect(() => { skipViewedRef.current = ps.skipViewedEnabled; }, [ps.skipViewedEnabled]);
  useEffect(() => { viewedPathsRef.current = ps.viewedPaths; }, [ps.viewedPaths]);
  useEffect(() => { searchQueryRef.current = ps.searchQuery; }, [ps.searchQuery]);

  const navigateFile = useCallback((direction: 'next' | 'prev' | 'random') => {
    const f = filesRef.current;
    if (f.length === 0) return;
    // Shared with useNavigation's `navigate` so Shuffle and Skip-Viewed behave
    // identically whether you navigate from the viewer or the detached playlist.
    // This used to be a separate copy that ignored both toggles — which is why
    // Shuffle appeared to do nothing when navigating from the viewer.
    // While a search is active, Next/Back/Random cycle the matches only. Read
    // from a ref, not the memoized activeIndices, for the same reason the other
    // toggles are: this callback must keep a stable identity or the global
    // keydown listener re-subscribes on every file move.
    const picked = pickNextIndexFiltered({
      action: direction === 'prev' ? 'back' : direction,
      files: f,
      activeIndices: computeActiveIndices(f, searchQueryRef.current),
      currentIndex: indexRef.current,
      shuffleEnabled: shuffleRef.current,
      skipViewedEnabled: skipViewedRef.current,
      viewedPaths: viewedPathsRef.current,
      resetViewed: () => ps.setViewedPaths(new Set()),
    });
    if (picked === null) return;
    const newIdx = picked;
    ps.setCurrentIndex(newIdx);
    indexRef.current = newIdx;
    // Mark as viewed
    if (f[newIdx]) {
      ps.setViewedPaths(prev => new Set(prev).add(f[newIdx].fullPath));
    }
    doExtract(f[newIdx]?.fullPath);
    window.electronAPI?.broadcastState({ currentIndex: newIdx });
  }, [doExtract]);

  // Viewer drop = replace playlist
  // startIndex: only the Explorer "Open this file" verb passes it — the whole
  // folder loads, but the viewer starts on the clicked file instead of the first.
  const handleViewerDrop = useCallback((loadedFiles: FileInfo[], sortDest: string | null, startIndex = 0) => {
    const start = startIndex >= 0 && startIndex < loadedFiles.length ? startIndex : 0;
    ps.setFiles(loadedFiles);
    ps.setCurrentIndex(start);
    ps.setSortDestination(sortDest);
    ps.setViewedPaths(new Set([loadedFiles[start]?.fullPath].filter(Boolean)));
    filesRef.current = loadedFiles;
    indexRef.current = start;
    if (loadedFiles[start]) doExtract(loadedFiles[start].fullPath);
    window.electronAPI?.broadcastState({ files: loadedFiles, currentIndex: start, sortDestination: sortDest });
  }, [doExtract]);

  // Docked playlist drop = append to bottom of playlist
  const handlePlaylistDrop = useCallback((loadedFiles: FileInfo[], sortDest: string | null) => {
    const currentFiles = filesRef.current;
    const existingPaths = new Set(currentFiles.map(f => f.fullPath));
    const newFiles = loadedFiles.filter(f => !existingPaths.has(f.fullPath));
    if (newFiles.length === 0) return;
    const combined = [...currentFiles, ...newFiles];
    ps.setFiles(combined);
    filesRef.current = combined;
    if (sortDest) ps.setSortDestination(sortDest);
    window.electronAPI?.broadcastState({ files: combined, sortDestination: sortDest });
  }, []);

  const { dragging: viewerDragging, containerRef: viewerDropRef } = useDropZone(handleViewerDrop);
  const { dragging: playlistDragging, containerRef: playlistDropRef } = useDropZone(handlePlaylistDrop);

  // Docked panel state — load saved values
  const [panelWidth, setPanelWidth] = useState(320);
  const [playlistVisible, setPlaylistVisible] = useState(true);
  const [centerPage, setCenterPage] = useState(false);
  const [controlsHideDelay, setControlsHideDelay] = useState(1500);
  const [controlBarMode, setControlBarMode] = useState<'auto-hide' | 'hover-only' | 'always-visible'>('auto-hide');
  const [settingsOpen, setSettingsOpen] = useState(false);
  // F1 cheat-sheet overlay. While it's open we disable the global hotkey
  // dispatcher (below) so a stray sort key can't fire at the cheat-sheet —
  // which is why ShortcutsOverlay handles its own F1/Esc close.
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [repackMode, setRepackMode] = useState(false);
  // Path of a file the user invoked Explorer's "Repack this CBZ" verb on,
  // waiting for its extraction to complete. Once `images.length > 0` and the
  // viewer's current file matches this path, we flip into repack mode and
  // clear this state.
  const [pendingRepackPath, setPendingRepackPath] = useState<string | null>(null);
  const [savedLogHeight, setSavedLogHeight] = useState(112);
  const [darkBgBrightness, setDarkBgBrightness] = useState(26);
  const [lightBgBrightness, setLightBgBrightness] = useState(232);
  const [repackColumns, setRepackColumns] = useState(3);
  const [repackThumbnailSize, setRepackThumbnailSize] = useState(150);
  const [repackPanelWidth, setRepackPanelWidth] = useState(40);

  useEffect(() => {
    if (!window.electronAPI) return;
    window.electronAPI.loadConfig().then((cfg: any) => {
      if (cfg.dockedPanelWidth) setPanelWidth(cfg.dockedPanelWidth);
      if (cfg.playlistVisible !== undefined) setPlaylistVisible(cfg.playlistVisible);
      if (cfg.centerPage !== undefined) setCenterPage(cfg.centerPage);
      if (cfg.controlsHideDelay) setControlsHideDelay(cfg.controlsHideDelay);
      if (cfg.controlBarMode) setControlBarMode(cfg.controlBarMode);
      if (cfg.darkBgBrightness !== undefined) setDarkBgBrightness(cfg.darkBgBrightness);
      if (cfg.lightBgBrightness !== undefined) setLightBgBrightness(cfg.lightBgBrightness);
      if (cfg.repackColumns) setRepackColumns(cfg.repackColumns);
      if (cfg.repackThumbnailSize) setRepackThumbnailSize(cfg.repackThumbnailSize);
      if (cfg.repackPanelWidth) setRepackPanelWidth(cfg.repackPanelWidth);
      if (cfg.logHeight) setSavedLogHeight(cfg.logHeight);
      // Set beep settings for CbzViewer
      (window as any).__cbzSettings = {
        beepOnLastPage: cfg.beepOnLastPage ?? true,
        beepVolume: cfg.beepVolume ?? 0.15,
        beepPitch: cfg.beepPitch ?? 600,
      };
    });
  }, []);

  // Resizable docked panel — clamped by content width in center mode
  // Lock panel width when entering compare mode
  const comparePanelLock = useRef<number | null>(null);
  useEffect(() => {
    if (ps.compareMode) {
      comparePanelLock.current = panelWidth;
    } else {
      comparePanelLock.current = null;
    }
  }, [ps.compareMode]);

  const handlePanelResize = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = panelWidth;
    const onMove = (ev: MouseEvent) => {
      const delta = startX - ev.clientX;
      let maxW = 600;

      // In compare mode, lock panel to its width at compare start
      if (comparePanelLock.current !== null) {
        maxW = comparePanelLock.current;
      }

      // In center mode, limit panel width so images aren't covered
      if (centerPage && comparePanelLock.current === null) {
        const viewer = (window as any).__cbzViewer;
        if (viewer) {
          const cw = viewer.getContentWidth?.() ?? 0;
          if (cw > 0) {
            const windowWidth = window.innerWidth;
            const toggleW = 12;
            maxW = Math.min(maxW, windowWidth - cw - toggleW - 20);
          }
        }
      }

      setPanelWidth(Math.max(330, Math.min(maxW, startW + delta)));
    };
    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }, [panelWidth, centerPage]);

  // Broadcast full playlist state to detached window whenever anything changes
  useEffect(() => {
    if (!window.electronAPI || ps.isDocked) return;
    window.electronAPI.broadcastPlaylistState({
      files: ps.files,
      currentIndex: ps.currentIndex,
      sortDestination: ps.sortDestination,
      viewedPaths: [...ps.viewedPaths], // Serialize Set to array
      shuffleEnabled: ps.shuffleEnabled,
      skipViewedEnabled: ps.skipViewedEnabled,
      searchQuery: ps.searchQuery,
      writeLogsEnabled: ps.writeLogsEnabled,
      thumbListEnabled: ps.thumbListEnabled,
      thumbLayout: ps.thumbLayout,
      globalHotkeys: ps.globalHotkeys,
      paneDark: ps.paneDark,
      viewerDark: ps.viewerDark,
      isDocked: ps.isDocked,
      renamingIndex: ps.renamingIndex,
      compareMode: ps.compareMode,
      compareFileIndex: ps.compareFileIndex,
      comparePickMode: ps.comparePickMode,
      comparePickTwoMode: ps.comparePickTwoMode,
      compareLeftIndex: ps.compareLeftIndex,
      categories: ps.categories,
      stats: ps.stats,
      logEntries: ps.logEntries,
      sessionStartTime: ps.sessionStartTime,
      canUndo: !!ps.lastUndo,
      // So a quit from the detached playlist window can graduate any pending
      // held purge — the detached window doesn't otherwise know what's held.
      pendingPurgeHeldPath: (ps.lastUndo && ps.lastUndo.categoryId === 'purge')
        ? ps.lastUndo.destPath
        : undefined,
    });
  }, [ps.files, ps.currentIndex, ps.sortDestination, ps.viewedPaths, ps.shuffleEnabled,
      ps.skipViewedEnabled, ps.searchQuery, ps.globalHotkeys, ps.paneDark, ps.viewerDark, ps.isDocked, ps.categories,
      ps.stats, ps.logEntries,
      ps.renamingIndex, ps.compareMode, ps.compareFileIndex, ps.comparePickMode,
      ps.comparePickTwoMode, ps.compareLeftIndex, ps.lastUndo]);

  // Listen for actions from detached playlist window.
  // The IPC listener is registered ONCE (preload's on* helpers can't be
  // unsubscribed, so re-registering would stack duplicates). It must therefore
  // never close over `ps` directly: it used to, and kept the FIRST render's
  // state forever — files = [] — so Next/Back/Random, sort, undo and shuffle
  // from the detached window silently did nothing, and a playlist click showed
  // the file without moving the highlight (so a following sort/purge hit the
  // highlighted file, not the one on screen). The handler is rebuilt every
  // render into a ref; the one-time listener always calls the latest version.
  const playlistActionRef = useRef<(action: any) => void>(() => {});
  useLayoutEffect(() => {
    playlistActionRef.current = (action: any) => {
      switch (action.type) {
        case 'navigate': ps.navigate(action.direction); break;
        case 'refresh': ps.refreshPlaylist(); break;
        case 'jumpTo': {
          ps.jumpTo(action.index);
          // Also trigger extraction in viewer
          const file = filesRef.current[action.index];
          if (file) {
            indexRef.current = action.index;
            doExtract(file.fullPath);
          }
          break;
        }
        case 'setShuffle': ps.setShuffleEnabled(action.value); break;
        case 'setSearchQuery': ps.setSearchQuery(action.value); break;
        case 'setSkipViewed': ps.setSkipViewedEnabled(action.value); break;
        case 'setWriteLogs': ps.setWriteLogsEnabled(action.value); break;
        case 'setThumbList': ps.setThumbListEnabled(action.value); break;
        case 'setGlobalHotkeys': ps.setGlobalHotkeys(action.value); break;
        case 'setPaneDark': ps.setPaneDark(action.value); break;
        case 'setViewerDark': ps.handleViewerTheme(action.value); break;
        case 'toggleDocked': ps.handleToggleDocked(); break;
        case 'startRenaming': ps.startRenaming(); break;
        case 'setRenamingIndex': ps.setRenamingIndex(action.value); break;
        case 'rename': ps.handleRename(action.oldPath, action.newName); break;
        case 'deleteFiles': ps.handleDeleteFiles(action.paths); break;
        case 'removeFromPlaylist': ps.handleRemoveFromPlaylist(action.paths); break;
        case 'compareWithCurrent': ps.startCompareWithFile(action.index); break;
        case 'cycleComparePick': ps.cycleComparePick(); break;
        case 'cancelComparePick': ps.cancelComparePick(); break;
        case 'exitCompare': ps.exitCompare(); break;
        case 'filesLoaded': {
          ps.setFiles(action.files);
          ps.setCurrentIndex(0);
          ps.setSortDestination(action.sortDestination);
          ps.setViewedPaths(new Set([action.files[0]?.fullPath].filter(Boolean)));
          filesRef.current = action.files;
          indexRef.current = 0;
          if (action.files[0]) doExtract(action.files[0].fullPath);
          break;
        }
        case 'sort': ps.handleSort(action.categoryId); break;
        case 'undo': ps.handleUndo(); break;
        // Ctrl+Q pressed in the detached playlist window. The session counts
        // live here in the viewer, so the viewer runs the quit — the detached
        // window used to quit by itself and no session log was ever written.
        case 'quit': handleAction('quit'); break;
        case 'openSettings': setSettingsOpen(true); break;
        case 'repack': if (images.length > 0 && !repackMode && !ps.compareMode && !deletingPageRef.current) setRepackMode(true); break;
        case 'enterComparePickMode': ps.enterComparePickMode(); break;
        case 'randomizePlaylist': ps.randomizePlaylist(); break;
        case 'filesAppended': {
          const currentFiles = filesRef.current;
          const existingPaths = new Set(currentFiles.map((f: FileInfo) => f.fullPath));
          const newFiles = action.files.filter((f: FileInfo) => !existingPaths.has(f.fullPath));
          if (newFiles.length > 0) {
            const combined = [...currentFiles, ...newFiles];
            ps.setFiles(combined);
            filesRef.current = combined;
            if (action.sortDestination) ps.setSortDestination(action.sortDestination);
          }
          break;
        }
      }
    };
  });
  useEffect(() => {
    if (!window.electronAPI) return;
    window.electronAPI.onPlaylistAction((action: any) => playlistActionRef.current(action));
  }, []);

  // Explorer launch dispatch (main → viewer): files arrive here after main has
  // batched a cold-start or second-instance argv via its debounce, parsed the
  // flags, and resolved paths to FileInfo. We route to the same semantics the
  // in-app drag-drop uses (single = replace, multi = append) or to ad-hoc
  // compare (appends to playlist + enters compare) or to repack (appends,
  // switches cursor, waits for extraction, enters repack mode).
  useEffect(() => {
    if (!window.electronAPI) return;
    if (typeof (window.electronAPI as any).onExplorerOpen !== 'function') return;
    window.electronAPI.onExplorerOpen(({ files, mode, sortDestination, startPath }) => {
      if (!files || files.length === 0) return;
      if (mode === 'replace') {
        let startIndex = 0;
        if (startPath) {
          // Windows paths are case-insensitive; Explorer's %1 casing can differ
          // from what the folder scan returns.
          const want = startPath.toLowerCase();
          startIndex = files.findIndex(f => f.fullPath.toLowerCase() === want);
          if (startIndex < 0) {
            startIndex = 0;
            ps.addLog(`Couldn't find "${startPath.split(/[\\/]/).pop() ?? startPath}" in its folder — started at the first file instead`, 'text-amber-400', '⚠️');
          }
        }
        handleViewerDrop(files, sortDestination, startIndex);
      } else {
        handlePlaylistDrop(files, sortDestination);
      }
    });
    window.electronAPI.onExplorerCompare(({ left, right }) => {
      if (!left || !right) return;
      ps.enterAdhocCompare(left, right);
    });
    if (typeof (window.electronAPI as any).onExplorerRepack === 'function') {
      window.electronAPI.onExplorerRepack(({ file }) => {
        if (!file) return;
        // Append the file to the playlist (dedup), switch cursor to it,
        // kick off extraction. The pendingRepackPath state + the watcher
        // useEffect below will flip into repack mode once images arrive.
        const currentFiles = filesRef.current;
        const existingIdx = currentFiles.findIndex(f => f.fullPath === file.fullPath);
        if (existingIdx >= 0) {
          // Already in playlist — just jump to it and extract.
          ps.setCurrentIndex(existingIdx);
          indexRef.current = existingIdx;
          doExtract(file.fullPath);
        } else {
          const updated = [...currentFiles, file];
          ps.setFiles(updated);
          filesRef.current = updated;
          const newIdx = updated.length - 1;
          ps.setCurrentIndex(newIdx);
          indexRef.current = newIdx;
          window.electronAPI?.broadcastState({ files: updated, currentIndex: newIdx });
          doExtract(file.fullPath);
        }
        setPendingRepackPath(file.fullPath);
      });
    }
  }, [handleViewerDrop, handlePlaylistDrop, ps.enterAdhocCompare, doExtract, ps.addLog]);

  // Watcher: when Explorer's "Repack this CBZ" verb fires we set
  // `pendingRepackPath` and kick off extraction. Repack mode requires
  // `images.length > 0` (Settings/state guard in the dispatcher and the
  // RepackViewer itself), so we can't enter repack until extraction
  // completes. This effect flips us in once that's true for the file we
  // asked about, then clears the pending flag.
  useEffect(() => {
    if (!pendingRepackPath) return;
    if (extracting) return;
    if (images.length === 0) return;
    const currentFile = ps.files[ps.currentIndex];
    if (!currentFile || currentFile.fullPath !== pendingRepackPath) return;
    // Avoid colliding with compare mode — don't auto-enter repack from
    // underneath a comparison. User can exit compare and re-invoke if needed.
    if (ps.compareMode || ps.comparePickMode || ps.comparePickTwoMode) {
      setPendingRepackPath(null);
      return;
    }
    setRepackMode(true);
    setPendingRepackPath(null);
  }, [pendingRepackPath, extracting, images.length, ps.files, ps.currentIndex, ps.compareMode, ps.comparePickMode, ps.comparePickTwoMode]);

  // ─── Delete page (Ctrl+Shift+X) ───────────────────────────────────────────
  const performDeletePages = useCallback(async (ctx: DeleteContext, indices: number[]) => {
    if (deletingPageRef.current || !window.electronAPI) return;
    if (indices.length >= ctx.totalPages) { showNotice("Can't delete every page — a file needs at least one page left"); return; }
    // A sort may be moving this very file, or the detached playlist may have
    // moved on while the Left/Right box was open. Rewriting a file that is
    // gone or leaving would strand a copy, so only act on the file on screen.
    if (ps.isProcessing) { showNotice('Still sorting — try again in a moment'); return; }
    const onScreen = filesRef.current[indexRef.current];
    if (!onScreen || onScreen.fullPath !== ctx.path || loadedPathRef.current !== ctx.path) {
      showNotice('That file is no longer on screen — nothing was deleted');
      return;
    }
    deletingPageRef.current = true;
    setDeletingPage(true);
    ps.setBusyFile(ctx.path);
    const name = ctx.path.split(/[\\/]/).pop() ?? ctx.path;
    const sorted = [...indices].sort((a, b) => a - b);
    const label = sorted.length === 1 ? `page ${sorted[0] + 1}` : `pages ${sorted.map(i => i + 1).join(' and ')}`;
    try {
      const result = await window.electronAPI.deletePages(ctx.path, ctx.slot, sorted);
      if (!result?.success) {
        ps.addLog(`Couldn't delete ${label} of ${name} — ${result?.error ?? 'unknown error'}`, 'text-red-400', '❌');
        // Only add "not changed" when main hasn't already said what state the
        // file is in — a failed final rename leaves it as <name>.part, and
        // telling the user it "was not changed" then would be false.
        const err = result?.error ?? 'unknown error';
        const saysState = /\.part|changed/i.test(err);
        alert(`Couldn't delete ${label}: ${err}${saysState ? '' : '\n\nThe file was not changed.'}`);
        return;
      }
      ps.remapPagesAfterDelete(ctx.path, sorted);
      ps.addLog(`Deleted ${label} of ${name}${result.backedUp ? ' (original saved in [Repack Backup])' : ''}`, 'text-orange-400', '🗑️');
      // Keep your place: pages after the deleted one(s) move down to fill the gap.
      const left = result.pagesLeft ?? (ctx.totalPages - sorted.length);
      const page = Math.max(0, Math.min(ctx.displayedPage - sorted.filter(i => i < ctx.displayedPage).length, left - 1));
      // Reload only if the file is still the one on screen — if you moved on
      // while it was being rewritten, don't yank you back to it.
      const shown = filesRef.current[indexRef.current];
      if (shown && shown.fullPath === ctx.path) {
        setViewRestore({ path: ctx.path, viewMode: ctx.viewMode, page });
        doExtract(ctx.path);
      }
    } finally {
      ps.setBusyFile(null);
      deletingPageRef.current = false;
      setDeletingPage(false);
    }
  }, [doExtract, showNotice, ps.addLog, ps.remapPagesAfterDelete, ps.setBusyFile, ps.isProcessing]);

  const requestDeletePage = useCallback(() => {
    if (repackMode || ps.compareMode || ps.comparePickMode || ps.comparePickTwoMode) {
      showNotice('Delete page works in the normal reader only');
      return;
    }
    if (deletingPageRef.current) { showNotice('Still deleting — one moment'); return; }
    const path = loadedPathRef.current;
    const viewer = (window as any).__cbzViewer;
    const st = viewer?.getPageState?.() as { viewMode: ViewMode; displayedPage: number; totalPages: number } | undefined;
    if (extracting || error || !extractionId || !path || !st) return;
    if (st.viewMode === 'scroll') { showNotice('Switch to 1-page or dual view to delete a page'); return; }
    if (st.totalPages <= 1) { showNotice("Can't delete the only page in this file"); return; }
    const ctx: DeleteContext = { path, slot: extractionId, viewMode: st.viewMode, displayedPage: st.displayedPage, totalPages: st.totalPages };
    const dp = st.displayedPage;
    if (st.viewMode !== 'single' && dp + 1 < st.totalPages) {
      // Two pages on screen: ask. Left/right are screen positions.
      const leftIdx = st.viewMode === 'dual-rtl' ? dp + 1 : dp;
      const rightIdx = st.viewMode === 'dual-rtl' ? dp : dp + 1;
      setDeletePrompt({ ...ctx, leftIdx, rightIdx });
      return;
    }
    performDeletePages(ctx, [dp]);
  }, [repackMode, ps.compareMode, ps.comparePickMode, ps.comparePickTwoMode, extracting, error, extractionId, showNotice, performDeletePages]);

  const handleDeletePick = useCallback((pick: DeletePick) => {
    const p = deletePrompt;
    if (!p) return;
    setDeletePrompt(null);
    const indices = pick === 'left' ? [p.leftIdx] : pick === 'right' ? [p.rightIdx] : [p.leftIdx, p.rightIdx];
    performDeletePages(p, indices);
  }, [deletePrompt, performDeletePages]);
  const cancelDeletePrompt = useCallback(() => setDeletePrompt(null), []);
  // The saved spot is for the ONE reload right after a delete. This effect
  // runs after the reloaded viewer has mounted (and read it), so clear it —
  // otherwise leaving Compare/Repack, which remounts the viewer, would jump
  // back to that old spot.
  useEffect(() => { setViewRestore(prev => (prev ? null : prev)); }, [extractKey]);

  const handleAction = useCallback((action: HotkeyAction) => {
    const viewer = (window as any).__cbzViewer;
    switch (action) {
      case 'next-page': viewer?.nextPage(); break;
      case 'prev-page': viewer?.prevPage(); break;
      case 'first-page': viewer?.firstPage(); break;
      case 'last-page': viewer?.lastPage(); break;
      case 'fullscreen': window.electronAPI?.toggleFullscreen(); break;
      case 'toggle-playlist': if (ps.isDocked) setPlaylistVisible(v => !v); break;
      case 'toggle-center': if (showDockedPanel) setCenterPage(c => !c); break;
      // Ctrl+I — toggle Immerse. Docked-only (matches the panel toggle + immerse's
      // mutual exclusivity with detached). Suppressed in compare/repack so it
      // doesn't fire while those modes own the screen/keyboard.
      case 'toggle-immerse':
        if (ps.isDocked && !ps.compareMode && !repackMode) ps.setImmerseEnabled(!ps.immerseEnabled);
        break;
      case 'rename': ps.startRenaming(); break;
      case 'escape':
        if (ps.compareMode) ps.exitCompare();
        else if (ps.comparePickMode || ps.comparePickTwoMode) ps.cancelComparePick();
        else if (ps.renamingIndex !== null) ps.setRenamingIndex(null);
        break;
      case 'view-single': viewer?.setViewMode('single'); break;
      case 'view-dual-ltr': viewer?.setViewMode('dual-ltr'); break;
      case 'view-dual-rtl': viewer?.setViewMode('dual-rtl'); break;
      case 'view-scroll': viewer?.setViewMode('scroll'); break;
      case 'next-file': {
        const file = filesRef.current[indexRef.current];
        if (file) {
          const pos = `[${indexRef.current + 1}/${filesRef.current.length}]`;
          ps.addLog(`${pos} ⏭️ Skipped: ${file.name}`, 'text-zinc-500', '⏭️');
          ps.incrementStat('skipped');
        }
        navigateFile('next');
        break;
      }
      case 'prev-file': navigateFile('prev'); break;
      case 'random-file': navigateFile('random'); break;
      case 'clear-log': ps.clearLog(); break;
      case 'enter-compare': ps.enterComparePickMode(); break;
      case 'delete-page': requestDeletePage(); break;
      case 'enter-repack':
        // Only enter repack if there's something extracted to repack, and
        // we're not already mid-compare. No-op if already in repack mode.
        if (deletingPageRef.current) { showNotice('Still deleting a page — one moment'); break; }
        if (!repackMode && !ps.compareMode && images.length > 0) setRepackMode(true);
        break;
      case 'toggle-shortcuts': setShortcutsOpen(v => !v); break;
      case 'focus-search':
        // Reveal the panel first if it's hidden — otherwise Ctrl+F would appear
        // to do nothing. Focus is deferred by TWO frames, not one: when the panel
        // was hidden, React still has to render the input before it can be
        // focused, and a single rAF can land before that commit.
        // NOTE: no-ops when the playlist is DETACHED — the docked panel isn't
        // mounted then, so there's no input in this window. The detached window
        // has its own Ctrl+F for its own box.
        if (!playlistVisible) setPlaylistVisible(true);
        requestAnimationFrame(() => requestAnimationFrame(() => {
          const el = searchInputRef.current;
          if (el) { el.focus(); el.select(); }
        }));
        break;
      case 'toggle-shuffle': ps.setShuffleEnabled(!ps.shuffleEnabled); break;
      case 'randomize-playlist': ps.randomizePlaylist(); break;
      case 'keep': case 'purge': case 'fix': case 'translate':
      case 'inquire': case 'unreadable':
        ps.handleSort(action); break;
      case 'undo':
        // In repack, Ctrl+Z is owned by RepackViewer (undo the last page delete),
        // so the global sort-undo must stand down there. Still active in compare
        // and normal viewing; handleUndo no-ops when there's no snapshot.
        if (!repackMode) ps.handleUndo(); break;
      case 'refresh': ps.refreshPlaylist(); break;
      case 'quit': {
        // Gate session log: must have a destination, logs enabled, AND session
        // longer than minLogSessionMinutes. Sessions shorter than the threshold
        // (e.g. quick checks) deliberately leave no log entry.
        const elapsedMs = Date.now() - ps.sessionStartTime;
        const minMs = Math.max(0, ps.minLogSessionMinutes) * 60_000;
        const meetsMinDuration = elapsedMs >= minMs;
        // If a purge is currently sitting in the holding folder (most recent
        // action was a purge that hasn't been undone or overwritten), tell
        // main to graduate it to the real Recycle Bin before quitting. Main
        // awaits the graduation so the file lands cleanly instead of getting
        // stranded for the next startup sweep.
        const pendingPurgeHeldPath = (ps.lastUndo && ps.lastUndo.categoryId === 'purge')
          ? ps.lastUndo.destPath
          : undefined;
        window.electronAPI?.quitApp({
          paneDark: ps.paneDark, viewerDark: ps.viewerDark,
          isDocked: ps.isDocked, dockedPanelWidth: panelWidth,
          playlistVisible, centerPage,
          writeLogsEnabled: ps.writeLogsEnabled,
          sessionLog: (ps.sortDestination && ps.writeLogsEnabled && meetsMinDuration) ? {
            sortDestination: ps.sortDestination,
            startTime: ps.sessionStartTime,
            endTime: Date.now(),
            stats: ps.stats,
            pages: ps.pageStats,
          } : undefined,
          pendingPurgeHeldPath,
          // Held because it was still undoable; main writes it before quitting.
          // Taken either way (so it is forgotten), sent only if logging is on.
          pendingReadingLine: ((held) => ps.writeLogsEnabled ? held : undefined)(ps.takePendingReadingLine()),
        });
        break;
      }
    }
  }, [navigateFile, ps.handleSort, ps.isDocked, ps.paneDark, ps.viewerDark, ps.compareMode, ps.comparePickMode, ps.comparePickTwoMode, panelWidth, playlistVisible, centerPage, repackMode, images.length, ps.shuffleEnabled, ps.enterComparePickMode, ps.randomizePlaylist, ps.minLogSessionMinutes, ps.lastUndo, ps.handleUndo, ps.immerseEnabled, ps.setImmerseEnabled, ps.pageStats, requestDeletePage, showNotice]);

  // Mirror the persisted UI settings into the main process on every change.
  // This is an in-memory push (no disk write), so it's cheap even while the
  // panel divider is being dragged. Main keeps the latest copy and writes it
  // from the window 'close' handlers, which is what makes closing via the
  // window X / Alt+F4 persist these — that route never reaches the app:quit IPC
  // that used to be the ONLY thing writing them.
  //
  // KEEP THIS LIST IN SYNC with the quitApp payload in the 'quit' case above;
  // they're the same set of settings, minus sessionLog/pendingPurgeHeldPath
  // (which are quit-only actions, not persisted state).
  useEffect(() => {
    window.electronAPI?.reportUiState?.({
      paneDark: ps.paneDark, viewerDark: ps.viewerDark,
      isDocked: ps.isDocked, dockedPanelWidth: panelWidth,
      playlistVisible, centerPage,
      writeLogsEnabled: ps.writeLogsEnabled,
    });
  }, [ps.paneDark, ps.viewerDark, ps.isDocked, panelWidth, playlistVisible,
      centerPage, ps.writeLogsEnabled]);

  // includePageNav is off while repacking so the viewer's arrow page-nav doesn't
  // eat the keys — RepackViewer owns arrow/shift-arrow thumbnail navigation then.
  // Other hotkeys (sort, undo, quit, immerse) stay live in repack by design.
  useHotkeys({ onAction: handleAction, includePageNav: !repackMode, disabled: settingsOpen || shortcutsOpen || deletePrompt !== null });

  const currentFile = ps.files[ps.currentIndex] ?? null;
  // "Left"/"right" files in compare mode. Pick-two and Explorer-launched compare
  // both use compareLeftIndex; pick-one uses currentIndex. Right is always
  // compareFileIndex.
  const compareLeftFileIdx = ps.compareLeftIndex ?? ps.currentIndex;
  const compareLeftFile = ps.files[compareLeftFileIdx] ?? null;
  const compareRightFile = ps.compareFileIndex !== null ? (ps.files[ps.compareFileIndex] ?? null) : null;
  // Compare 2 summary: page check over the two extracted compare slots. Runs once
  // both sides of THIS pair are extracted (compareLoadedKey); a new pair restarts
  // it, a swap does not (the box mirrors the result instead).
  const compareLeftPath = compareLeftFile?.fullPath ?? '';
  const compareRightPath = compareRightFile?.fullPath ?? '';
  const pageCheck = usePageCheck({
    active: ps.compareMode && compareLoadedKey === `${compareLeftPath}\n${compareRightPath}`,
    leftSlot: 'compare-left',
    rightSlot: 'compare-right',
    leftPath: compareLeftPath,
    rightPath: compareRightPath,
    runKey: `${compareLeftPath}\n${compareRightPath}`,
    onError: (msg) => ps.addLog(`Compare page check failed: ${msg}`, 'text-red-400', '❌'),
  });
  // The selected pair can change while compare is open (e.g. a file-navigation key moves
  // the current file). The pages on screen don't follow, so the summary says so and both
  // Delete buttons refuse — otherwise Delete would remove a file that isn't shown.
  const compareOnScreen = pairOnScreen(compareLoadedKey, `${compareLeftPath}\n${compareRightPath}`);
  const compareCheck: CheckState = compareOnScreen === 'different'
    ? { status: 'failed', reason: 'the selected files changed. Press Escape and reopen compare' }
    : (compareSwapped ? mirrorState(pageCheck.state) : pageCheck.state);
  const refuseStaleCompareDelete = (): boolean => {
    if (compareOnScreen !== 'different') return false;
    ps.addLog('Delete refused: the files on screen are no longer the selected pair. Press Escape and reopen compare.', 'text-red-400', '❌');
    return true;
  };
  const showDockedPanel = ps.isDocked && playlistVisible;
  // Center-page offset: shift viewer content left by half the panel width
  const toggleWidth = ps.isDocked ? 12 : 0;
  const totalPanelWidth = showDockedPanel ? panelWidth + toggleWidth : (ps.isDocked ? toggleWidth : 0);
  const centerOffset = centerPage && totalPanelWidth > 0 ? totalPanelWidth / 2 : 0;

  return (
    <div className="h-full w-full flex transition-colors relative" style={{ backgroundColor: darkMode ? `rgb(${darkBgBrightness},${darkBgBrightness},${darkBgBrightness})` : `rgb(${lightBgBrightness},${lightBgBrightness},${lightBgBrightness})` }}>
      {/* Viewer area (drop = replace) */}
      <div ref={viewerDropRef} className="flex-1 min-w-0 relative overflow-hidden">
        {viewerDragging && (
          <div className="absolute inset-0 bg-blue-500/20 border-2 border-dashed border-blue-400 flex items-center justify-center z-50">
            <p className="text-blue-300 text-xl font-semibold">Drop to replace playlist</p>
          </div>
        )}
        {/* Compare Mode */}
        {ps.compareMode && (compareLeftImages.length === 0 || compareRightImages.length === 0) && (
          <div className={`h-full flex items-center justify-center ${darkMode ? 'text-zinc-500' : 'text-zinc-600'}`}>
            <p className="text-sm">Loading files for comparison...</p>
          </div>
        )}
        {ps.compareMode && compareLeftImages.length > 0 && compareRightImages.length > 0 && (
          <CompareViewer
            leftImages={compareSwapped ? compareRightImages : compareLeftImages}
            leftExtractionId={compareSwapped ? compareRightId : compareLeftId}
            leftName={compareSwapped ? (compareRightFile?.name ?? '') : (compareLeftFile?.name ?? '')}
            rightImages={compareSwapped ? compareLeftImages : compareRightImages}
            rightExtractionId={compareSwapped ? compareLeftId : compareRightId}
            rightName={compareSwapped ? (compareLeftFile?.name ?? '') : (compareRightFile?.name ?? '')}
            check={compareCheck}
            leftFacts={compareSwapped ? pageCheck.right : pageCheck.left}
            rightFacts={compareSwapped ? pageCheck.left : pageCheck.right}
            darkMode={darkMode}
            summaryOpen={ps.compareSummaryOpen}
            summaryOffset={ps.compareSummaryOffset}
            onSummaryMoved={ps.moveCompareSummary}
            onToggleSummary={ps.toggleCompareSummary}
            onSwap={() => setCompareSwapped(s => !s)}
            onDeleteLeft={async () => {
              const fileToDelete = compareSwapped ? compareRightFile : compareLeftFile;
              if (refuseStaleCompareDelete()) return;
              if (fileToDelete) {
                // Wait for the actual trash result before exiting compare. If trash
                // failed (e.g. long-path failure surfaced via addLog), keep compare
                // open so the user sees they're still on the file that wasn't deleted.
                const r = await ps.handleDeleteFiles([fileToDelete.fullPath]);
                if (r.failed === 0) ps.exitCompare();
              }
            }}
            onDeleteRight={async () => {
              const fileToDelete = compareSwapped ? compareLeftFile : compareRightFile;
              if (refuseStaleCompareDelete()) return;
              if (fileToDelete) {
                const r = await ps.handleDeleteFiles([fileToDelete.fullPath]);
                if (r.failed === 0) ps.exitCompare();
              }
            }}
            onExit={ps.exitCompare}
          />
        )}

        {/* Repack Mode */}
        {repackMode && images.length === 0 && (
          <div className={`h-full flex items-center justify-center ${darkMode ? 'text-zinc-500' : 'text-zinc-600'}`}>
            <p className="text-sm">Loading file for repack...</p>
          </div>
        )}
        {repackMode && images.length > 0 && currentFile && (
          <RepackViewer
            images={images}
            imageNames={imageNames}
            extractionId={extractionId ?? ''}
            fileName={currentFile.name}
            initialFolderName={topLevelFolder}
            darkMode={darkMode}
            centerPage={centerPage}
            dockedPanelWidth={showDockedPanel ? panelWidth : 0}
            initialColumns={repackColumns}
            initialPanelWidthPercent={repackPanelWidth}
            onRepack={async (keepIndices, renames, folderName, newFileName) => {
              if (!currentFile || !extractionId) return;
              const oldPath = currentFile.fullPath;
              const result = await window.electronAPI?.repackCbz(oldPath, extractionId, keepIndices, renames as Record<string, string>, folderName, newFileName);
              if (result?.success) {
                const newPath = result.newPath ?? oldPath;
                if (newPath !== oldPath) applyRepackRename(oldPath, newPath);
                setRepackMode(false);
                doExtract(newPath);
              } else {
                alert(`Repack failed: ${result?.error}`);
              }
            }}
            onSave={async (keepIndices, renames, folderName, newFileName) => {
              if (!currentFile || !extractionId) return;
              const oldPath = currentFile.fullPath;
              const result = await window.electronAPI?.repackCbz(oldPath, extractionId, keepIndices, renames as Record<string, string>, folderName, newFileName);
              if (result?.success) {
                const newPath = result.newPath ?? oldPath;
                if (newPath !== oldPath) applyRepackRename(oldPath, newPath);
                // Stay in repack mode; re-extract so the viewer reflects the saved state.
                doExtract(newPath);
              } else {
                alert(`Save failed: ${result?.error}`);
              }
            }}
            onCancel={() => setRepackMode(false)}
          />
        )}

        {/* Normal viewer (hidden during compare/repack) */}
        {!ps.compareMode && !repackMode && (
          <>
            {ps.files.length === 0 && (
              <div className={`h-full flex items-center justify-center text-center ${darkMode ? 'text-zinc-500' : 'text-zinc-600'}`}>
                <div>
                  <p className="text-2xl mb-2">CBZ Player v5</p>
                  <p className="text-sm">Viewer Window</p>
                  <p className={`text-xs mt-4 ${darkMode ? 'text-zinc-600' : 'text-zinc-500'}`}>
                    Drop CBZ files or a folder here to start
                  </p>
                </div>
              </div>
            )}
            {extracting && (
              <div className={`h-full flex flex-col items-center justify-center gap-3 ${darkMode ? 'text-zinc-500' : 'text-zinc-600'}`}>
                <p className="text-sm truncate max-w-md px-4">{extractProgress.status || `Extracting ${currentFile?.name}...`}</p>
                <div className={`w-64 h-1.5 rounded-full overflow-hidden ${darkMode ? 'bg-zinc-800' : 'bg-zinc-300'}`}>
                  <div
                    className="h-full bg-blue-500 rounded-full transition-all duration-200"
                    style={{ width: `${extractProgress.percent}%` }}
                  />
                </div>
                <p className="text-xs tabular-nums">{extractProgress.percent}%</p>
              </div>
            )}
            {error && !extracting && (
              <div className="h-full flex items-center justify-center text-red-400">
                <div className="text-center">
                  <p className="text-sm mb-1">Failed to open</p>
                  <p className="text-xs max-w-md">{error}</p>
                </div>
              </div>
            )}
            {!extracting && !error && images.length > 0 && (
              <CbzViewer
                key={extractKey}
                images={images}
                extractionId={extractionId ?? '0'}
                darkMode={darkMode}
                onPagesShown={handlePagesShown}
                initialViewMode={viewRestore && viewRestore.path === currentFile?.fullPath ? viewRestore.viewMode : undefined}
                initialPage={viewRestore && viewRestore.path === currentFile?.fullPath ? viewRestore.page : undefined}
                onNextFile={() => navigateFile('next')}
                onPrevFile={() => navigateFile('prev')}
                centerPage={centerPage}
                centerOffset={centerOffset}
                onToggleCenter={showDockedPanel ? () => setCenterPage(c => !c) : undefined}
                controlsHideDelay={controlsHideDelay}
                controlBarMode={controlBarMode}
                bgColor={darkMode ? `rgb(${darkBgBrightness},${darkBgBrightness},${darkBgBrightness})` : `rgb(${lightBgBrightness},${lightBgBrightness},${lightBgBrightness})`}
              />
            )}
          </>
        )}
      </div>

      {/* Playlist toggle button (visible when docked, thin subtle strip) */}
      {ps.isDocked && (
        <button
          onClick={() => setPlaylistVisible(v => !v)}
          className={`flex-shrink-0 w-3 h-full flex items-center justify-center transition-all opacity-30 hover:opacity-100 ${darkMode ? 'hover:bg-zinc-700 text-zinc-600 hover:text-zinc-300' : 'hover:bg-zinc-300 text-zinc-400 hover:text-zinc-600'}`}
          title={`${playlistVisible ? 'Hide' : 'Show'} playlist (F6)`}
        >
          <span className="text-[8px]">{playlistVisible ? '▶' : '◀'}</span>
        </button>
      )}

      {/* Docked playlist panel (drop = append) */}
      {showDockedPanel && (
        <div className="flex-shrink-0 h-full flex" style={{ width: panelWidth }}>
          {/* Resize handle */}
          <div
            className={`w-1 h-full cursor-ew-resize flex-shrink-0 ${darkMode ? 'hover:bg-blue-500/40' : 'hover:bg-blue-400/40'}`}
            onMouseDown={handlePanelResize}
          />
          <div className="flex-1 min-w-0 h-full overflow-hidden">
            <PlaylistPanel
              dragging={playlistDragging}
              dropRef={playlistDropRef}
              files={ps.files}
              currentIndex={ps.currentIndex}
              sortDestination={ps.sortDestination}
              viewedPaths={ps.viewedPaths}
              shuffleEnabled={ps.shuffleEnabled}
              skipViewedEnabled={ps.skipViewedEnabled}
              searchQuery={ps.searchQuery}
              onSetSearchQuery={ps.setSearchQuery}
              searchInputRef={searchInputRef}
              globalHotkeys={ps.globalHotkeys}
              paneDark={ps.paneDark}
              viewerDark={ps.viewerDark}
              isDocked={ps.isDocked}
              categories={ps.categories}
              stats={ps.stats}
              logEntries={ps.logEntries}
              sessionStartTime={ps.sessionStartTime}
              onSetShuffle={ps.setShuffleEnabled}
              onSetSkipViewed={ps.setSkipViewedEnabled}
              writeLogsEnabled={ps.writeLogsEnabled}
              onSetWriteLogs={ps.setWriteLogsEnabled}
              onSetGlobalHotkeys={ps.setGlobalHotkeys}
              onSetPaneDark={ps.setPaneDark}
              onSetViewerDark={(dark) => ps.handleViewerTheme(dark)}
              thumbListEnabled={ps.thumbListEnabled}
              thumbLayout={ps.thumbLayout}
              onSetThumbList={ps.setThumbListEnabled}
              immerseEnabled={ps.immerseEnabled}
              onSetImmerse={ps.setImmerseEnabled}
              onToggleDocked={ps.handleToggleDocked}
              onNavigate={(action) => {
                if (action === 'next') navigateFile('next');
                else if (action === 'back') navigateFile('prev');
                else navigateFile('random');
              }}
              onJumpTo={(idx) => {
                ps.setCurrentIndex(idx);
                indexRef.current = idx;
                ps.setViewedPaths(prev => new Set(prev).add(filesRef.current[idx]?.fullPath));
                doExtract(filesRef.current[idx]?.fullPath);
                window.electronAPI?.broadcastState({ currentIndex: idx });
              }}
              renamingIndex={ps.renamingIndex}
              onSetRenamingIndex={ps.setRenamingIndex}
              onRename={ps.handleRename}
              onSort={ps.handleSort}
              onUndo={ps.handleUndo}
              canUndo={!!ps.lastUndo}
              onDeleteFiles={ps.handleDeleteFiles}
              onRemoveFromPlaylist={ps.handleRemoveFromPlaylist}
              compareMode={ps.compareMode}
              comparePickMode={ps.comparePickMode}
              comparePickTwoMode={ps.comparePickTwoMode}
              compareLeftIndex={ps.compareLeftIndex}
              compareFileIndex={ps.compareFileIndex}
              onCompareWithCurrent={ps.startCompareWithFile}
              onCycleComparePick={ps.cycleComparePick}
              onCancelComparePick={ps.cancelComparePick}
              onOpenSettings={() => setSettingsOpen(true)}
              initialLogHeight={savedLogHeight}
              onRepack={() => { if (images.length > 0) setRepackMode(true); }}
            />
          </div>
        </div>
      )}

      {/* F1 shortcut cheat-sheet */}
      {shortcutsOpen && (
        <ShortcutsOverlay
          darkMode={darkMode}
          categories={ps.categories}
          onClose={() => setShortcutsOpen(false)}
        />
      )}

      {/* Delete page (Ctrl+Shift+X): left/right/both prompt, busy badge, short notices */}
      {deletePrompt && (
        <DeletePagePrompt
          leftPage={deletePrompt.leftIdx + 1}
          rightPage={deletePrompt.rightIdx + 1}
          bothAllowed={deletePrompt.totalPages > 2}
          darkMode={darkMode}
          onPick={handleDeletePick}
          onCancel={cancelDeletePrompt}
        />
      )}
      {(deletingPage || viewerNotice) && (
        <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[65] pointer-events-none">
          <div className={`rounded-md px-4 py-2 text-sm shadow-lg ${darkMode ? 'bg-zinc-800 text-zinc-100' : 'bg-zinc-900 text-white'}`}>
            {deletingPage ? 'Deleting page…' : viewerNotice}
          </div>
        </div>
      )}

      {/* Settings Modal */}
      <SettingsModal
        isOpen={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        onSaved={() => {
          // Reload settings from saved config
          window.electronAPI?.loadConfig().then((cfg: any) => {
            if (cfg.categories?.length > 0) ps.setCategories(cfg.categories);
            if (cfg.controlsHideDelay) setControlsHideDelay(cfg.controlsHideDelay);
            if (cfg.controlBarMode) setControlBarMode(cfg.controlBarMode);
            if (cfg.darkBgBrightness !== undefined) setDarkBgBrightness(cfg.darkBgBrightness);
            if (cfg.lightBgBrightness !== undefined) setLightBgBrightness(cfg.lightBgBrightness);
            if (cfg.repackColumns) setRepackColumns(cfg.repackColumns);
            if (cfg.repackThumbnailSize) setRepackThumbnailSize(cfg.repackThumbnailSize);
            if (cfg.repackPanelWidth) setRepackPanelWidth(cfg.repackPanelWidth);
            if (cfg.minLogSessionMinutes !== undefined) ps.setMinLogSessionMinutes(cfg.minLogSessionMinutes);
            (window as any).__cbzSettings = {
              beepOnLastPage: cfg.beepOnLastPage ?? true,
              beepVolume: cfg.beepVolume ?? 0.15,
              beepPitch: cfg.beepPitch ?? 600,
            };
          });
        }}
        darkMode={darkMode}
        onLiveBgChange={(dark, light) => {
          setDarkBgBrightness(dark);
          setLightBgBrightness(light);
        }}
        thumbLayout={ps.thumbLayout}
        onSetThumbLayout={ps.setThumbLayout}
      />
    </div>
  );
}

// ─── Playlist Window (thin IPC client — mirrors viewer state) ──────────────────

function PlaylistWindow() {
  // All state received from the viewer window via IPC
  const [state, setState] = useState<any>({
    files: [], currentIndex: 0, sortDestination: null, viewedPaths: [],
    shuffleEnabled: false, skipViewedEnabled: false, searchQuery: '', globalHotkeys: false,
    paneDark: true, viewerDark: true, isDocked: false,
    renamingIndex: null, compareMode: false, compareFileIndex: null,
    comparePickMode: false, comparePickTwoMode: false, compareLeftIndex: null,
  });

  // Ctrl+F focus target for this window's own search box. The query itself
  // lives in the viewer (single source of truth) and arrives via state:update.
  const playlistSearchRef = useRef<HTMLInputElement | null>(null);

  // Receive state updates from viewer
  useEffect(() => {
    if (!window.electronAPI) return;
    window.electronAPI.onPlaylistStateUpdate((newState: any) => {
      setState(newState);
    });
    // Also handle legacy broadcasts for file loading
    window.electronAPI.onStateUpdate((s: any) => {
      // If viewer sends file updates, merge them
      if (s.files) setState((prev: any) => ({ ...prev, files: s.files, currentIndex: s.currentIndex ?? prev.currentIndex }));
    });
  }, []);

  // Helper: send action to viewer
  const send = useCallback((action: any) => {
    window.electronAPI?.sendPlaylistAction(action);
  }, []);

  // Drop on playlist = append (send to viewer to handle)
  const handleFilesLoaded = useCallback((loadedFiles: FileInfo[], sortDest: string | null) => {
    send({ type: 'filesAppended', files: loadedFiles, sortDestination: sortDest });
  }, [send]);

  const { dragging, containerRef } = useDropZone(handleFilesLoaded);

  const handleAction = useCallback((action: HotkeyAction) => {
    switch (action) {
      case 'next-file': send({ type: 'navigate', direction: 'next' }); break;
      case 'prev-file': send({ type: 'navigate', direction: 'back' }); break;
      case 'random-file': send({ type: 'navigate', direction: 'random' }); break;
      case 'rename': send({ type: 'startRenaming' }); break;
      case 'refresh': send({ type: 'refresh' }); break;
      case 'escape':
        if (state.compareMode) send({ type: 'exitCompare' });
        else if (state.comparePickMode || state.comparePickTwoMode) send({ type: 'cancelComparePick' });
        break;
      case 'enter-compare': send({ type: 'enterComparePickMode' }); break;
      case 'enter-repack': send({ type: 'repack' }); break;
      case 'toggle-shuffle': send({ type: 'setShuffle', value: !state.shuffleEnabled }); break;
      case 'focus-search': playlistSearchRef.current?.focus(); break;
      case 'randomize-playlist': send({ type: 'randomizePlaylist' }); break;
      // Sort keys. Missing from this window since v0.5.0 — useHotkeys dispatched
      // them and they fell through, so only the sort BUTTONS worked here. Same
      // route as the buttons (onSort below): the viewer runs handleSort on the
      // file it is actually showing.
      case 'keep': case 'purge': case 'fix': case 'translate':
      case 'inquire': case 'unreadable':
        send({ type: 'sort', categoryId: action }); break;
      case 'undo': send({ type: 'undo' }); break;
      // Hand the quit to the viewer: only it has the session stats and page
      // counts the session log needs. Quitting from here directly skipped the
      // log entirely. (If the viewer is gone, main quits the app anyway.)
      case 'quit': send({ type: 'quit' }); break;
    }
  }, [send, state.compareMode, state.comparePickMode, state.comparePickTwoMode, state.shuffleEnabled]);

  useHotkeys({ onAction: handleAction });

  const viewedPathsSet = React.useMemo(() => new Set<string>(state.viewedPaths || []), [state.viewedPaths]);

  return (
    <div className="h-full w-full">
      <PlaylistPanel
        dragging={dragging}
        dropRef={containerRef}
        files={state.files}
        currentIndex={state.currentIndex}
        sortDestination={state.sortDestination}
        viewedPaths={viewedPathsSet}
        shuffleEnabled={state.shuffleEnabled}
        skipViewedEnabled={state.skipViewedEnabled}
        searchQuery={state.searchQuery ?? ''}
        onSetSearchQuery={(v: string) => send({ type: 'setSearchQuery', value: v })}
        searchInputRef={playlistSearchRef}
        globalHotkeys={state.globalHotkeys}
        paneDark={state.paneDark}
        viewerDark={state.viewerDark}
        categories={state.categories}
        stats={state.stats}
        logEntries={state.logEntries}
        sessionStartTime={state.sessionStartTime}
        isDocked={state.isDocked}
        onSetShuffle={(v) => send({ type: 'setShuffle', value: v })}
        onSetSkipViewed={(v) => send({ type: 'setSkipViewed', value: v })}
        writeLogsEnabled={state.writeLogsEnabled}
        onSetWriteLogs={(v) => send({ type: 'setWriteLogs', value: v })}
        thumbListEnabled={state.thumbListEnabled}
        thumbLayout={state.thumbLayout}
        onSetThumbList={(v) => send({ type: 'setThumbList', value: v })}
        onSetGlobalHotkeys={(v) => send({ type: 'setGlobalHotkeys', value: v })}
        onSetPaneDark={(v) => send({ type: 'setPaneDark', value: v })}
        onSetViewerDark={(v) => send({ type: 'setViewerDark', value: v })}
        onToggleDocked={() => send({ type: 'toggleDocked' })}
        onNavigate={(dir) => send({ type: 'navigate', direction: dir })}
        onJumpTo={(idx) => send({ type: 'jumpTo', index: idx })}
        renamingIndex={state.renamingIndex}
        onSetRenamingIndex={(idx) => send({ type: 'setRenamingIndex', value: idx })}
        onRename={(oldPath, newName) => send({ type: 'rename', oldPath, newName })}
        onSort={(categoryId) => send({ type: 'sort', categoryId })}
        onUndo={() => send({ type: 'undo' })}
        canUndo={!!state.canUndo}
        onDeleteFiles={(paths) => send({ type: 'deleteFiles', paths })}
        onRemoveFromPlaylist={(paths) => send({ type: 'removeFromPlaylist', paths })}
        compareMode={state.compareMode}
        comparePickMode={state.comparePickMode}
        comparePickTwoMode={state.comparePickTwoMode}
        compareLeftIndex={state.compareLeftIndex}
        compareFileIndex={state.compareFileIndex}
        onCompareWithCurrent={(idx) => send({ type: 'compareWithCurrent', index: idx })}
        onCycleComparePick={() => send({ type: 'cycleComparePick' })}
        onCancelComparePick={() => send({ type: 'cancelComparePick' })}
        onOpenSettings={() => send({ type: 'openSettings' })}
        onRepack={() => send({ type: 'repack' })}
      />
    </div>
  );
}

// ─── Root ──────────────────────────────────────────────────────────────────────

export default function App() {
  const [windowType, setWindowType] = useState<'viewer' | 'playlist' | null>(null);

  useEffect(() => {
    if (window.electronAPI) {
      window.electronAPI.getWindowType().then(setWindowType);
    } else {
      const hash = window.location.hash;
      setWindowType(hash === '#playlist' ? 'playlist' : 'viewer');
    }
  }, []);

  if (!windowType) return null;
  return windowType === 'viewer' ? <ViewerWindow /> : <PlaylistWindow />;
}
