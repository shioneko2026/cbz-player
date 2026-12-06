import fs from 'fs';
import path from 'path';

export interface SessionLogData {
  sortDestination: string;
  startTime: number;
  endTime: number;
  stats: {
    opened: number;
    skipped: number;
    kept: number;
    purged: number;
    fixed: number;
    translated: number;
    inquired: number;
    unreadable: number;
  };
  /** Pages shown on screen for the files sorted into each category. Absent
   *  from payloads sent before this was added — then the page column is left
   *  out entirely rather than printed as zeros. */
  pages?: {
    kept: number;
    purged: number;
    fixed: number;
    translated: number;
    inquired: number;
    unreadable: number;
  };
}

// ─── Where the logs live ─────────────────────────────────────────────────────
// Everything goes in one folder inside the sort destination (user's call,
// 2026-12-06): the "[004-" prefix keeps it near the top of the folder list,
// which is what the old top-level log file's name was for.
export const LOG_FOLDER_NAME = '[004-CBZ Player Logs]';
const SESSION_LOG_NAME = 'Session log.txt';
const OLD_SESSION_LOG_NAME = '[004-CBZ_Sorter_SESSIONLOG].txt';

export type LogWriteResult = { ok: true } | { ok: false; error: string };

const pad2 = (n: number) => String(n).padStart(2, '0');
/** Local calendar date, yyyy-mm-dd. (toISOString() would give the UTC date,
 *  which put sessions started 00:00–06:59 in Indonesia on the previous day.) */
function localDate(d: Date): string {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}
/** Local 24-hour time. Built by hand: toLocaleTimeString's hour12:false can
 *  print midnight as "24:xx" on some ICU builds. */
function localTime(d: Date, withSeconds = true): string {
  const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  return withSeconds ? `${hm}:${pad2(d.getSeconds())}` : hm;
}

/**
 * Make sure the log folder exists, and move the pre-2026-12 session log
 * (which sat loose in the sort destination) into it. If the folder already
 * has a session log — an old app version wrote the loose file again — the
 * loose one is moved in under its own name rather than merged or dropped.
 */
function ensureLogFolder(sortDestination: string): string {
  const dir = path.join(sortDestination, LOG_FOLDER_NAME);
  fs.mkdirSync(dir, { recursive: true });
  const oldPath = path.join(sortDestination, OLD_SESSION_LOG_NAME);
  if (fs.existsSync(oldPath)) {
    const newPath = path.join(dir, SESSION_LOG_NAME);
    let target = newPath;
    if (fs.existsSync(newPath)) {
      target = path.join(dir, `Session log (moved from old location ${localDate(new Date())}).txt`);
      let n = 2;
      while (fs.existsSync(target)) target = path.join(dir, `Session log (moved from old location ${localDate(new Date())} ${n++}).txt`);
    }
    fs.renameSync(oldPath, target);
  }
  return dir;
}

/**
 * Write session stats to the session log in the log folder.
 *
 * Format (changed from v4.1's append-to-bottom layout):
 *   - Newest session at the TOP of the file (prepended on each write).
 *   - Each entry shows a prominent "Processed N files" total so the user
 *     can scan at a glance how productive a session was.
 *   - `Processed` = sum of all real sort actions (kept + purged + fixed +
 *     translated + inquired + unreadable). Opened and Skipped are shown
 *     separately as context (files looked at vs decided on).
 *
 * Prepending requires a read-modify-write of the whole file each session.
 * Session logs are small (a few hundred bytes per session) so this stays
 * cheap even after years of use.
 */
export function saveSessionLog(data: SessionLogData): LogWriteResult {
  if (!data.sortDestination) return { ok: false, error: 'No sort folder is set, so there is nowhere to write the log' };
  const start = new Date(data.startTime);
  const end = new Date(data.endTime);
  const durationSec = Math.floor((data.endTime - data.startTime) / 1000);
  const h = String(Math.floor(durationSec / 3600)).padStart(2, '0');
  const m = String(Math.floor((durationSec % 3600) / 60)).padStart(2, '0');
  const s = String(durationSec % 60).padStart(2, '0');

  const dateStr = localDate(start);
  const startStr = localTime(start);
  const endStr = localTime(end);

  const { stats } = data;
  const totalProcessed = stats.kept + stats.purged + stats.fixed +
                         stats.translated + stats.inquired + stats.unreadable;

  // Each stat line: 13-char label, then the file count; with page counts,
  // "N files" and "N pages" columns. Lines up in monospace viewers.
  //
  // Page counts arrive over IPC untyped. If any is not a whole number, leave
  // the page column out and SAY so in the entry, rather than print "NaN".
  const pageKeys = ['kept', 'purged', 'fixed', 'translated', 'inquired', 'unreadable'] as const;
  const pagesValid = !!data.pages && pageKeys.every(k => Number.isInteger(data.pages![k]) && data.pages![k] >= 0);
  const pages = pagesValid ? data.pages : undefined;
  const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one + ' ' : many}`;
  const row = (label: string, value: number, pageCount?: number) => {
    const name = `  ${(label + ':').padEnd(13)}`;
    if (pageCount === undefined) return `${name}${String(value).padStart(5)}`;
    return `${name}${plural(value, 'file', 'files').padStart(11)}${plural(pageCount, 'page', 'pages').padStart(13)}`.trimEnd();
  };
  const totalPages = pages
    ? pages.kept + pages.purged + pages.fixed + pages.translated + pages.inquired + pages.unreadable
    : 0;

  const entry = [
    '============================================================',
    `[Session: ${dateStr}  ${startStr} -> ${endStr}  (${h}:${m}:${s})]`,
    `Processed ${totalProcessed} files  (Opened: ${stats.opened}, Skipped: ${stats.skipped})`,
    ...(pages ? [`Pages read: ${totalPages}`] : []),
    ...(data.pages && !pagesValid ? ['Pages read: (not recorded — the page counts received were invalid)'] : []),
    '',
    row('Keep', stats.kept, pages?.kept),
    row('Purge', stats.purged, pages?.purged),
    row('To Fix', stats.fixed, pages?.fixed),
    row('Translate', stats.translated, pages?.translated),
    row('Inquire', stats.inquired, pages?.inquired),
    row('Unreadable', stats.unreadable, pages?.unreadable),
    '============================================================',
    '',
    '',
  ].join('\n');

  // Failures are returned, not swallowed: a session that silently never
  // reached the log is a hole in the monthly analysis nobody would notice.
  try {
    const logPath = path.join(ensureLogFolder(data.sortDestination), SESSION_LOG_NAME);
    let existing = '';
    if (fs.existsSync(logPath)) existing = fs.readFileSync(logPath, 'utf-8');
    fs.writeFileSync(logPath, entry + existing, 'utf-8');
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message ?? String(err) };
  }
}

// ─── Per-comic reading log, one file per month ───────────────────────────────
export interface ReadingLine {
  /** When the comic was sorted (epoch ms). Decides the month file. */
  sortedAt: number;
  /** Category label as the session log spells it (Keep, Purge, To Fix, ...). */
  decision: string;
  pagesRead: number;
  /** 0 = unknown. */
  totalPages: number;
  /** Time the comic was on screen, opening to sorting (breaks included). */
  msOnComic: number;
  fileName: string;
}

const READING_HEADER = (month: string) => [
  `# CBZ Player — comics sorted in ${month}, one line each, oldest first.`,
  '# Columns: date  time  decision  pages read/total  time on the comic  file name',
  '# "Time on the comic" runs from opening it to sorting it, so a break taken mid-comic counts too.',
  '',
].join('\n') + '\n';

/** Append one comic to "Reading yyyy-mm.txt" (local month of sortedAt). */
export function appendReadingLine(sortDestination: string, line: ReadingLine): LogWriteResult {
  if (!sortDestination) return { ok: false, error: 'No sort folder is set' };
  const ok = line && Number.isFinite(line.sortedAt) && typeof line.decision === 'string' && typeof line.fileName === 'string'
    && Number.isInteger(line.pagesRead) && line.pagesRead >= 0 && Number.isInteger(line.totalPages) && line.totalPages >= 0
    && Number.isFinite(line.msOnComic) && line.msOnComic >= 0;
  if (!ok) return { ok: false, error: 'The reading-log line received was malformed, so it was not written' };
  try {
    const d = new Date(line.sortedAt);
    const month = localDate(d).slice(0, 7);
    const file = path.join(ensureLogFolder(sortDestination), `Reading ${month}.txt`);
    const secs = Math.round(line.msOnComic / 1000);
    const time = `${Math.floor(secs / 60)}m ${pad2(secs % 60)}s`;
    const pages = `${line.pagesRead}/${line.totalPages > 0 ? line.totalPages : '?'} pages`;
    const text = `${localDate(d)} ${localTime(d, false)}  ${line.decision.padEnd(11)}${pages.padEnd(16)}${time.padStart(9)}   ${line.fileName}\n`;
    fs.appendFileSync(file, (fs.existsSync(file) ? '' : READING_HEADER(month)) + text, 'utf-8');
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message ?? String(err) };
  }
}
