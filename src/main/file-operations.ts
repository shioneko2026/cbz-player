import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';

/**
 * Long-path-safe wrapper for any fs operation that takes a user-supplied path.
 * On Windows, prefixes with \\?\ (via path.toNamespacedPath) so fs bypasses the
 * default MAX_PATH = 260 limit that ANSI APIs enforce. No-op on other platforms.
 */
const nsp = (p: string): string => path.toNamespacedPath(p);

export interface FileInfo {
  name: string;
  fullPath: string;
  sizeBytes: number;
  createdDate?: string;
}

export interface CategoryConfig {
  id: string;
  label: string;
  folderName: string;
  hotkey: string;
  color: string;
  parentCategory?: string;
  dupeFolderName?: string;
  isPurge?: boolean;
  // Optional per-category override — parent directory where this category's
  // folder is created. When set, wins over the global useSourceFolder /
  // customOutputFolder default. Empty/undefined = use global default.
  outputPath?: string;
}

/**
 * File extensions we accept as "archive that might contain comic images."
 * The extractor itself uses magic bytes and doesn't care about extension,
 * so the only thing this filter controls is which on-disk files we'll even
 * try to load.
 *   .cbz — primary, default file association, all right-click verbs
 *   .zip / .rar / .7z — accepted everywhere internally (drag-drop, folder
 *     scans, argv loading, Repack verb). Default Open verb NOT registered
 *     on these (would clobber the user's existing archive-handler default
 *     for every .zip / .rar / .7z on the system); user can opt in via
 *     "Open with > Choose another app > Always use this app" if they want.
 */
export const SUPPORTED_ARCHIVE_EXTS = ['.cbz', '.zip', '.rar', '.7z'];

function hasSupportedExt(name: string): boolean {
  const lower = name.toLowerCase();
  return SUPPORTED_ARCHIVE_EXTS.some(ext => lower.endsWith(ext));
}

export const DEFAULT_CATEGORIES: CategoryConfig[] = [
  { id: 'keep', label: 'Keep', folderName: '[00-Keep]', hotkey: 'k', color: 'emerald', dupeFolderName: '[Keep Dupes]' },
  { id: 'purge', label: 'Purge', folderName: '', hotkey: 'p', color: 'red', isPurge: true },
  { id: 'fix', label: 'To Fix', folderName: '[Needs Fixing]', hotkey: 'f', color: 'amber', dupeFolderName: '[Fix Dupes]' },
  { id: 'translate', label: 'Translate', folderName: '[To Be Translated OG]', hotkey: 't', color: 'sky', dupeFolderName: '[To Be TL Dupes]' },
  { id: 'inquire', label: 'Inquire', folderName: '[00-Inquire]', hotkey: 'i', color: 'purple', parentCategory: 'keep' },
  { id: 'unreadable', label: 'Unreadable', folderName: '[File Name Too Long]', hotkey: 'u', color: 'rose' },
];

/**
 * Scan a folder for supported archive files (see SUPPORTED_ARCHIVE_EXTS),
 * sorted alphabetically (natural sort). Used by drag-drop folder load,
 * the env-var auto-load, and the Explorer "Open in CBZ Player" folder verb.
 */
export function scanForCbzFiles(folderPath: string): FileInfo[] {
  if (!fs.existsSync(nsp(folderPath))) return [];

  const entries = fs.readdirSync(nsp(folderPath), { withFileTypes: true });
  const cbzFiles: FileInfo[] = [];

  for (const entry of entries) {
    if (entry.isFile() && hasSupportedExt(entry.name)) {
      const fullPath = path.join(folderPath, entry.name);
      try {
        const stat = fs.statSync(nsp(fullPath));
        cbzFiles.push({
          name: entry.name,
          fullPath,
          sizeBytes: stat.size,
          createdDate: stat.birthtime.toISOString().split('T')[0],
        });
      } catch {
        // Skip files we can't stat
      }
    }
  }

  // Natural sort: handles "page1, page2, ..., page10" correctly
  cbzFiles.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  return cbzFiles;
}

/**
 * Build FileInfo objects from an array of specific file paths.
 * Filters to supported archive extensions that exist on disk.
 */
export function getFileInfoFromPaths(filePaths: string[]): FileInfo[] {
  const cbzFiles: FileInfo[] = [];

  for (const fp of filePaths) {
    if (!hasSupportedExt(fp)) continue;
    try {
      const stat = fs.statSync(nsp(fp));
      if (stat.isFile()) {
        cbzFiles.push({
          name: path.basename(fp),
          fullPath: fp,
          sizeBytes: stat.size,
          createdDate: stat.birthtime.toISOString().split('T')[0],
        });
      }
    } catch {
      // Skip files that don't exist or can't be accessed
    }
  }

  cbzFiles.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
  return cbzFiles;
}

/**
 * Determine the sort destination base folder from a list of file paths.
 * If all files are in the same folder, return that folder.
 * If files are from multiple folders, return null (caller should prompt user).
 */
export function detectSortDestination(filePaths: string[]): string | null {
  const folders = new Set(filePaths.map(fp => path.dirname(fp)));
  if (folders.size === 1) {
    return [...folders][0];
  }
  return null; // Multiple source folders
}

/**
 * Pick the parent directory where this category's subfolder should be created.
 * Precedence: per-category outputPath override > global customOutputFolder > source dir.
 */
export function resolveCategoryBasePath(
  category: CategoryConfig,
  useSourceFolder: boolean,
  customOutputFolder: string,
  sourceDirFallback: string,
): string {
  const override = category.outputPath?.trim();
  if (override) return override;
  if (!useSourceFolder && customOutputFolder) return customOutputFolder;
  return sourceDirFallback;
}

/**
 * Move a file to a sort category folder. Handles dupe detection.
 * Returns { moved: true, destPath, isDupe } or throws on error.
 */
export function sortFile(
  filePath: string,
  baseFolder: string,
  category: CategoryConfig,
  categories: CategoryConfig[],
): { destPath: string; isDupe: boolean } {
  if (!fs.existsSync(nsp(filePath))) {
    throw new Error(`Source file not found: ${path.basename(filePath)}`);
  }

  // If the base folder sits on a drive that isn't currently mounted, fail
  // loudly up front rather than letting mkdir create ghost paths on
  // another drive. Drive roots are always short (3 chars) so they never
  // need the \\?\ long-path prefix — and more importantly, that prefix
  // makes existsSync return false for mounted drive roots on Windows.
  // Use the plain path here, not nsp().
  const baseRoot = path.parse(baseFolder).root;
  if (baseRoot && !fs.existsSync(baseRoot)) {
    throw new Error(`Drive ${baseRoot} is not available — cannot sort to ${baseFolder}`);
  }

  // Resolve destination folder. An explicit per-category override skips parent
  // nesting — the override IS the intended parent, so don't bury the subfolder
  // under the parent category's folder on top of it.
  const hasOverride = !!category.outputPath?.trim();
  let destFolder: string;
  if (category.parentCategory && !hasOverride) {
    const parent = categories.find(c => c.id === category.parentCategory);
    if (parent && parent.folderName) {
      destFolder = path.join(baseFolder, parent.folderName, category.folderName);
    } else {
      destFolder = path.join(baseFolder, category.folderName);
    }
  } else {
    destFolder = path.join(baseFolder, category.folderName);
  }

  // Ensure destination exists
  if (!fs.existsSync(nsp(destFolder))) {
    fs.mkdirSync(nsp(destFolder), { recursive: true });
  }

  const fileName = path.basename(filePath);
  let destPath = path.join(destFolder, fileName);
  let isDupe = false;

  // Check for dupe
  if (fs.existsSync(nsp(destPath))) {
    isDupe = true;
    if (category.dupeFolderName) {
      // Redirect to dupe folder
      const dupeFolder = path.join(baseFolder, category.dupeFolderName);
      if (!fs.existsSync(nsp(dupeFolder))) {
        fs.mkdirSync(nsp(dupeFolder), { recursive: true });
      }
      destPath = path.join(dupeFolder, fileName);
      // If dupe folder also has the file, add timestamp
      if (fs.existsSync(nsp(destPath))) {
        const ext = path.extname(fileName);
        const base = path.basename(fileName, ext);
        destPath = path.join(dupeFolder, `${base}_${Date.now()}${ext}`);
      }
    } else {
      // No dupe folder defined — force replace (for Inquire/Unreadable)
      fs.unlinkSync(nsp(destPath));
    }
  }

  // Move the file. renameSync fails with EXDEV across drives on Windows, so
  // fall back to copy+unlink in that one case (matches the repack handler's
  // approach for its temp-to-final move).
  try {
    fs.renameSync(nsp(filePath), nsp(destPath));
  } catch (err: any) {
    if (err?.code === 'EXDEV') {
      fs.copyFileSync(nsp(filePath), nsp(destPath));
      fs.unlinkSync(nsp(filePath));
    } else {
      throw err;
    }
  }
  return { destPath, isDupe };
}

/** Name of the per-drive undo-trash holding folder created at a drive's root. */
export const HOLDING_DIR_NAME = '.cbz-player-undo-trash';

/**
 * The holding folder on the SAME drive as `filePath` (e.g. `H:\.cbz-player-undo-trash`).
 *
 * WHY PER-DRIVE (session 18): the holding folder used to live only in
 * %APPDATA% on C:. Purging a file from another drive then couldn't be a rename
 * (EXDEV), so it fell back to a synchronous whole-file copy on the main process,
 * freezing the entire app for the copy's duration — a 220 MB file hung it until
 * Windows killed it. A same-drive rename is instant regardless of file size, and
 * the later graduation to the Recycle Bin stays on that drive too (instant).
 */
export function holdingFolderFor(filePath: string): string {
  return path.join(path.parse(filePath).root, HOLDING_DIR_NAME);
}

// Drive type per drive root, asked once per session (~0.25 s each).
const driveTypeCache = new Map<string, Promise<string>>();

/**
 * Windows drive type of a drive root: "Fixed", "Removable", "Network", "CDRom",
 * "Ram", "NoRootDirectory" or "Unknown". Uses .NET's DriveInfo, whose answer is
 * an enum name and so is the same on every Windows language (fsutil's text is
 * translated). A UNC path (\\server\share) is always "Network". If the query
 * itself fails, the result starts with "Unknown" and carries the reason, and it
 * is not cached so the next purge asks again.
 *
 * WHY (session 18 review): only Fixed drives have a Recycle Bin. On a USB stick
 * or a network drive, sending a held file "to the Recycle Bin" deletes it for
 * good, so those drives must not hold purges on themselves.
 */
export function getDriveType(root: string): Promise<string> {
  if (root.startsWith('\\\\')) return Promise.resolve('Network');
  const key = root.toUpperCase();
  const cached = driveTypeCache.get(key);
  if (cached) return cached;
  const query = new Promise<string>((resolve) => {
    const escaped = root.replace(/'/g, "''");
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `[System.IO.DriveInfo]::new('${escaped}').DriveType`],
      { timeout: 10000 }, (err, stdout) => {
        const type = String(stdout ?? '').trim();
        if (err || !type) {
          driveTypeCache.delete(key);
          resolve(`Unknown (${err?.message ?? 'no answer'})`);
        } else {
          resolve(type);
        }
      });
  });
  driveTypeCache.set(key, query);
  return query;
}

/** Create a holding folder if missing. A newly created per-drive one is hidden
 *  so it doesn't clutter the drive root in Explorer (cosmetic only — if attrib
 *  fails, the folder simply stays visible, which is self-evident to the user). */
function ensureHoldingFolder(dir: string, hide: boolean): void {
  if (fs.existsSync(nsp(dir))) return;
  fs.mkdirSync(nsp(dir), { recursive: true });
  if (hide) execFile('attrib', ['+h', dir], () => {});
}

/** Make the unique per-file subfolder and return the held path inside it. */
function makeHeldPath(holdingDir: string, filePath: string): string {
  const stamp = Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  const subdir = path.join(holdingDir, stamp);
  fs.mkdirSync(nsp(subdir), { recursive: true });
  return path.join(subdir, path.basename(filePath));
}

export interface HeldResult {
  destPath: string;
  /** The holding folder actually used — the caller records it for the startup sweep. */
  holdingFolder: string;
  /** Set when the fast same-drive path couldn't be used; the renderer logs it. */
  warning?: string;
}

/**
 * Move a file into an undo-trash holding folder used to make purge undoable.
 * Each held file gets its own UUID-ish subfolder so the file keeps its
 * original basename — that's what shell.trashItem will record in the real
 * Windows Recycle Bin when this file is eventually "graduated."
 *
 * Normal path (FIXED drives only): instant rename into the holding folder on
 * the file's own drive.
 * Fallback: copy into `fallbackFolder` (app data, on C:) ASYNCHRONOUSLY so the
 * app never freezes, and return a `warning` so the slower path is visible, not
 * silent. Used when the drive is not Fixed (USB stick, network drive — they
 * have no Recycle Bin, so holding there would make the later "send to Recycle
 * Bin" a permanent delete; on C: it lands in C:'s Recycle Bin as before), when
 * the drive type can't be determined, when the drive's holding folder can't be
 * created, or when the rename crosses volumes (e.g. a mount point).
 * Other rename errors (e.g. a file lock from extraction) are thrown so the
 * caller's retry loop handles them — they must NOT trigger a copy.
 */
export async function moveToHolding(filePath: string, fallbackFolder: string): Promise<HeldResult> {
  if (!fs.existsSync(nsp(filePath))) {
    throw new Error(`Source file not found: ${path.basename(filePath)}`);
  }

  const root = path.parse(filePath).root;
  const driveType = await getDriveType(root);
  let sameDriveProblem: string;
  if (driveType === 'Fixed') {
    const sameDrive = holdingFolderFor(filePath);
    let heldPath: string | null = null;
    try {
      ensureHoldingFolder(sameDrive, true);
      heldPath = makeHeldPath(sameDrive, filePath);
      fs.renameSync(nsp(filePath), nsp(heldPath));
      return { destPath: heldPath, holdingFolder: sameDrive };
    } catch (err: any) {
      if (heldPath) cleanupHoldingSubfolder(heldPath);
      // A rename error other than "different volume" is a real problem with the
      // file (locked, permissions, vanished) — surface it, don't copy around it.
      if (heldPath && err?.code !== 'EXDEV') throw err;
      sameDriveProblem = `Couldn't use a holding folder on ${root} (${err?.message ?? String(err)})`;
    }
  } else if (driveType.startsWith('Unknown')) {
    sameDriveProblem = `Couldn't tell what kind of drive ${root} is (${driveType}), so it was treated as having no Recycle Bin`;
  } else {
    sameDriveProblem = `${root} is a ${driveType.toLowerCase()} drive, which has no Recycle Bin`;
  }

  ensureHoldingFolder(fallbackFolder, false);
  const destPath = makeHeldPath(fallbackFolder, filePath);
  try {
    await fs.promises.copyFile(nsp(filePath), nsp(destPath));
  } catch (err) {
    // Never leave a half-written copy behind looking like a real held file.
    try { fs.unlinkSync(nsp(destPath)); } catch {}
    cleanupHoldingSubfolder(destPath);
    throw err;
  }
  await fs.promises.unlink(nsp(filePath));
  return {
    destPath,
    holdingFolder: fallbackFolder,
    warning: `${sameDriveProblem} — the file was copied to the app's own folder on C: instead, so it can still be undone and still goes to the Recycle Bin. Slower for big files.`,
  };
}

/**
 * Remove the empty subfolder that contained a held file (after the file has
 * been moved out — either restored via unsortFile or graduated to the real
 * Recycle Bin). Idempotent; tolerates the folder already being gone.
 */
export function cleanupHoldingSubfolder(heldPath: string): void {
  const subdir = path.dirname(heldPath);
  try {
    fs.rmdirSync(nsp(subdir));
  } catch {
    // Already gone, or somehow not empty — both fine to ignore here.
  }
}

/**
 * List all files currently in the holding folder. Called once at startup so
 * the caller can graduate any stranded files from a crashed previous session
 * to the real Recycle Bin. Returns absolute paths.
 *
 * ASYNC on purpose (session 18 review): it runs on startup for every holding
 * folder ever used. A synchronous read of a drive that is slow to answer
 * (asleep, disconnected) would freeze the whole app until Windows gives up;
 * async reads wait in the background instead. A folder that can't be read
 * (missing, drive not connected) has nothing to list — next startup retries.
 */
export async function listStrandedHoldingFiles(holdingFolder: string): Promise<string[]> {
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(nsp(holdingFolder), { withFileTypes: true });
  } catch {
    return [];
  }
  const out: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const subdir = path.join(holdingFolder, entry.name);
    try {
      const subEntries = await fs.promises.readdir(nsp(subdir), { withFileTypes: true });
      for (const sub of subEntries) {
        if (sub.isFile()) out.push(path.join(subdir, sub.name));
      }
    } catch {}
  }
  return out;
}

/**
 * Reverse a previous sort: move `currentPath` back to `originalPath`. Used by
 * the renderer-side single-level undo. Fails loud (throws) instead of silently
 * overwriting if there's already a different file sitting at `originalPath`,
 * because that would mean an external rename/move/drop happened between the
 * sort and the undo and we don't know which file the user actually wants.
 *
 * If the original parent folder no longer exists (e.g. user emptied the
 * source folder by sorting everything out of it), it's recreated lazily —
 * same as the forward sortFile does for category folders.
 */
export function unsortFile(currentPath: string, originalPath: string): FileInfo {
  if (!fs.existsSync(nsp(currentPath))) {
    throw new Error(`Sorted file is no longer at ${currentPath} — was it moved or renamed externally?`);
  }
  if (fs.existsSync(nsp(originalPath))) {
    throw new Error(`A file already exists at the original path: ${path.basename(originalPath)}. Move or rename it before undoing.`);
  }
  const originalDir = path.dirname(originalPath);
  if (!fs.existsSync(nsp(originalDir))) {
    fs.mkdirSync(nsp(originalDir), { recursive: true });
  }

  try {
    fs.renameSync(nsp(currentPath), nsp(originalPath));
  } catch (err: any) {
    if (err?.code === 'EXDEV') {
      fs.copyFileSync(nsp(currentPath), nsp(originalPath));
      fs.unlinkSync(nsp(currentPath));
    } else {
      throw err;
    }
  }

  const stat = fs.statSync(nsp(originalPath));
  return {
    name: path.basename(originalPath),
    fullPath: originalPath,
    sizeBytes: stat.size,
    createdDate: stat.birthtime.toISOString().split('T')[0],
  };
}

/**
 * Rename a file on disk. Returns the new FileInfo or throws on error.
 */
export function renameFile(oldPath: string, newName: string): FileInfo {
  const dir = path.dirname(oldPath);
  const newPath = path.join(dir, newName);

  if (fs.existsSync(nsp(newPath))) {
    throw new Error(`File already exists: ${newName}`);
  }
  if (!fs.existsSync(nsp(oldPath))) {
    throw new Error(`Source file not found: ${path.basename(oldPath)}`);
  }

  fs.renameSync(nsp(oldPath), nsp(newPath));
  const stat = fs.statSync(nsp(newPath));
  return { name: newName, fullPath: newPath, sizeBytes: stat.size };
}

/**
 * Ensure all sort category destination folders exist under the base folder.
 */
export function ensureSortFolders(baseFolder: string, categories: CategoryConfig[]): void {
  for (const cat of categories) {
    if (cat.isPurge || !cat.folderName) continue;

    let targetDir: string;
    if (cat.parentCategory) {
      const parent = categories.find(c => c.id === cat.parentCategory);
      if (parent && parent.folderName) {
        targetDir = path.join(baseFolder, parent.folderName, cat.folderName);
      } else {
        targetDir = path.join(baseFolder, cat.folderName);
      }
    } else {
      targetDir = path.join(baseFolder, cat.folderName);
    }

    if (!fs.existsSync(nsp(targetDir))) {
      fs.mkdirSync(nsp(targetDir), { recursive: true });
    }
  }
}
