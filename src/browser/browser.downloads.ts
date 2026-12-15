import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join, sep } from "node:path";
import { browserDir } from "./browser.paths.ts";
import { isSessionId } from "./browser.registry.ts";

// Each browser session's own downloads folder (browser/downloads/<session id>), so a page's downloads never land in
// the owner's ~/Downloads (spike WAVE4.md §2: Chrome on macOS ignores $HOME). The owner lists and fetches them on the
// dashboard, the session's agent with `browser downloads`. Kept DOWNLOADS_KEEP_MS after the session ends, then reaped.

/** A closed session's downloads folder is removed once it was last changed this long ago. */
export const DOWNLOADS_KEEP_MS = 7 * 24 * 3_600_000;
/** At most this many files are listed (newest first). */
export const DOWNLOADS_LIST_MAX = 200;
/** Longest file name served or listed. */
const NAME_MAX = 255;
const PRIVATE_DIR = 0o700;
/** Files the owner uploads to a file chooser go into a hidden folder of the session's own, never listed as downloads. */
const UPLOAD_PREFIX = ".upload-";
/** An upload folder the dashboard did not remove (no navigation or close seen, e.g. after a hand-back) goes after this long. */
export const UPLOAD_KEEP_MS = 3_600_000;

export type DownloadEntry = { name: string; size: number; mtime: number };

/** Root of every session's downloads folder. */
export const downloadsRoot = () => join(browserDir(), "downloads");

/** The downloads folder of a session; throws on anything that is not a session id (nothing else may reach a path). */
export function downloadsDir(id: string): string {
  if (!isSessionId(id)) throw new Error(`invalid browser session id ${JSON.stringify(id.slice(0, 40))}`);
  return join(downloadsRoot(), id);
}

const makePrivate = (dir: string) => {
  mkdirSync(dir, { recursive: true, mode: PRIVATE_DIR });
  chmodSync(dir, PRIVATE_DIR);
};

/** Creates the session's downloads folder (and the root), both 0700; returns its path. */
export function ensureDownloadsDir(id: string): string {
  const dir = downloadsDir(id);
  makePrivate(downloadsRoot());
  makePrivate(dir);
  return dir;
}

/** A new private folder for one upload's files, inside the session's downloads folder (hidden from the list). */
export const makeUploadDir = (id: string): string => mkdtempSync(join(ensureDownloadsDir(id), UPLOAD_PREFIX));

/** A name that can only mean a file directly in the folder: no separator, no NUL, not hidden (so never "." or ".."). */
export const isDownloadName = (name: string): boolean => name.length > 0 && name.length <= NAME_MAX && !name.startsWith(".") && !/[/\\\0]/.test(name);

/** The session's downloads, newest first, at most `limit`; `total` counts them all. Empty when the folder is not there. */
export function listDownloads(id: string, limit = DOWNLOADS_LIST_MAX): { files: DownloadEntry[]; total: number } {
  const dir = downloadsDir(id);
  if (!existsSync(dir)) return { files: [], total: 0 };
  const files: DownloadEntry[] = [];
  for (const name of readdirSync(dir)) {
    if (!isDownloadName(name)) continue;
    const st = lstatSync(join(dir, name), { throwIfNoEntry: false });
    if (st?.isFile()) files.push({ name, size: st.size, mtime: Math.round(st.mtimeMs) });
  }
  files.sort((a, b) => b.mtime - a.mtime || a.name.localeCompare(b.name));
  return { files: files.slice(0, Math.max(0, limit)), total: files.length };
}

/** How many downloads the session has (names and entry types only: no stat of each file, for the bdownloads poll). */
export function countDownloads(id: string): number {
  const dir = downloadsDir(id);
  if (!existsSync(dir)) return 0;
  return readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && isDownloadName(e.name)).length;
}

/** The real path of one download, or null: a bad name, no such regular file (also one gone meanwhile), or a link out of the folder. */
export function downloadPath(id: string, name: string): string | null {
  if (!isDownloadName(name)) return null;
  const dir = downloadsDir(id);
  try {
    const root = realpathSync(dir);
    const real = realpathSync(join(dir, name));
    if (!real.startsWith(root + sep)) return null;
    return statSync(real).isFile() ? real : null;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Error(`read download ${JSON.stringify(name.slice(0, 80))} of ${id}: ${(err as Error).message}`);
  }
}

/** Removes the upload folders (.upload-*) in one session's downloads folder that are older than `maxAgeMs`; returns how many. */
export function sweepUploads(dir: string, now: number, maxAgeMs = UPLOAD_KEEP_MS): number {
  let n = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory() || !e.name.startsWith(UPLOAD_PREFIX)) continue;
    const st = lstatSync(join(dir, e.name), { throwIfNoEntry: false });
    if (!st || now - st.mtimeMs < maxAgeMs) continue;
    rmSync(join(dir, e.name), { recursive: true, force: true });
    n++;
  }
  return n;
}

/**
 * Points the profile's own download folder (Chrome's download.default_directory pref) at the session's folder too, so
 * Chrome's default stops being the owner's ~/Downloads. Only called while we hold the profile (no Chrome runs on it);
 * an unreadable Preferences file is left alone (Chrome rebuilds it, and the launch flag still steers downloads).
 */
export function presetDownloadDir(profileDir: string, dir: string): boolean {
  const file = join(profileDir, "Default", "Preferences");
  let prefs: Record<string, any> = {};
  if (existsSync(file)) {
    try {
      prefs = JSON.parse(readFileSync(file, "utf8")) as Record<string, any>;
    } catch (err) {
      if (err instanceof SyntaxError) return false; // not ours to repair: see above
      throw new Error(`read the Chrome preferences of ${profileDir}: ${(err as Error).message}`);
    }
    if (typeof prefs !== "object" || prefs === null || Array.isArray(prefs)) return false;
  }
  prefs.download = { ...(prefs.download ?? {}), default_directory: dir, prompt_for_download: false };
  prefs.savefile = { ...(prefs.savefile ?? {}), default_directory: dir };
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.cm-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(prefs));
  renameSync(tmp, file);
  return true;
}

/**
 * Removes downloads folders of sessions that are gone (not in `live`) and unchanged for DOWNLOADS_KEEP_MS. A live
 * session's folder is touched on every pass, so the 7 days count from when its session was last seen; upload folders
 * older than UPLOAD_KEEP_MS go in every session's folder. Only real
 * directories named like a session id, directly under downloadsRoot(), are touched; returns how many went.
 */
export function sweepDownloads(live: Set<string>, now: number): number {
  const root = downloadsRoot();
  if (!existsSync(root)) return 0;
  let n = 0;
  for (const name of readdirSync(root)) {
    if (!isSessionId(name)) continue;
    const dir = join(root, name);
    const st = lstatSync(dir, { throwIfNoEntry: false });
    if (!st?.isDirectory()) continue;
    sweepUploads(dir, now); // the folder's age below is from before this
    if (live.has(name)) {
      utimesSync(dir, now / 1000, now / 1000);
      continue;
    }
    if (now - st.mtimeMs < DOWNLOADS_KEEP_MS) continue;
    rmSync(dir, { recursive: true, force: true });
    n++;
  }
  return n;
}
