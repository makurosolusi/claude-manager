import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { extname, isAbsolute, join, relative, sep } from "node:path";
import { appDir } from "../app.paths.ts";
import { CliError } from "../cli.error.ts";
import { browserShotsDir, ensureScreenshotsDir, isSecretPath, realFolder, screenshotsDir } from "./telegram.photo.roots.ts";

// The screenshot file checks. A manager names a file; only an image inside an allowed folder (telegram.photo.roots.ts) may leave, read once
// through a descriptor opened without following links, and checked again afterwards (same file, same place), so a link or
// a swap between the check and the read sends nothing. Folders are checked again on every send: config.json can be hand-edited.

/** Telegram's limit for any file a bot sends (sendDocument). */
export const SCREENSHOT_MAX_BYTES = 50 * 1024 * 1024;
/** Longest path accepted (PATH_MAX on Linux). */
const PATH_MAX = 4096;

const MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" };
/** What `telegram video` sends: a clip (mp4, webm) or an animation (gif, animated webp). */
const VIDEO_MIME: Record<string, string> = { ".mp4": "video/mp4", ".webm": "video/webm", ".gif": "image/gif", ".webp": "image/webp" };
/** The sounds a proof may hold. */
const AUDIO_MIME: Record<string, string> = { ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".wav": "audio/wav", ".ogg": "audio/ogg", ".oga": "audio/ogg", ".aac": "audio/aac", ".flac": "audio/flac" };
export const SOUND_EXTS: readonly string[] = Object.keys(AUDIO_MIME);
const WEBM = [0x1a, 0x45, 0xdf, 0xa3];
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff];

/** A screenshot read and checked; `dev`/`ino`/`size` let a later send see that it is still the same file. */
export interface ScreenshotFile {
  real: string;
  name: string;
  mime: string;
  size: number;
  dev: number;
  ino: number;
  /** Last change of the content (ms), so a file rewritten in place at the same size is told apart. */
  mtimeMs: number;
  bytes: Uint8Array<ArrayBuffer>;
}

export interface ScreenshotOptions {
  /** test-only: the app folder (default `appDir()`). */
  appDir?: string;
  /** test-only: the home folder (default `$HOME`). */
  home?: string;
  /** Check a video or animation (mp4, webm, gif, webp) instead of a still image; the same folders and limits apply. */
  video?: boolean;
  /** Check a sound (SOUND_EXTS) instead of a still image; the same folders and limits apply. */
  audio?: boolean;
  /** The default folders (shots folder, browser shots, `projects`) are allowed too; false = only the owner's folders (default true). */
  defaults?: boolean;
  /** Registered project folders, allowed with the defaults. */
  projects?: readonly string[];
  log?: (line: string) => void;
  /** test-only: runs after the bytes are read, before the file is checked again (a swap in between). */
  afterRead?: () => void;
}

/** `~` and `~/x` as the home folder; any other string as is; a non-string or one with NUL as null. */
export function expandHome(v: unknown, home = process.env.HOME || homedir()): string | null {
  if (typeof v !== "string" || v.includes("\0")) return null;
  return v === "~" ? home : v.startsWith("~/") ? join(home, v.slice(2)) : v;
}

const bad = (why: string) => new CliError(`screenshot refused: ${why}`, 1, "invalid", "screenshot-refused");
const errText = (err: unknown) => (err as NodeJS.ErrnoException).code ?? (err instanceof Error ? err.message : String(err));

/** `child` is `dir` or inside it, by whole path segments. */
function within(dir: string, child: string): boolean {
  const rel = relative(dir, child);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

/** The real path of `p`, or `p` itself when it does not exist (yet). */
function realOr(p: string): string {
  try {
    return realpathSync.native(p);
  } catch {
    return p; // a missing app folder still guards the path it would have
  }
}

/** True when the bytes start like the file type the extension names. */
function magicMatches(ext: string, b: Uint8Array): boolean {
  const starts = (sig: number[], at = 0) => sig.every((v, i) => b[at + i] === v);
  const text = (from: number, to: number) => new TextDecoder().decode(b.subarray(from, to));
  if (ext === ".mp4" || ext === ".m4a") return text(4, 8) === "ftyp";
  // An MPEG frame starts with eleven set bits and a layer; ADTS (bare aac) with twelve and no layer.
  if (ext === ".mp3") return text(0, 3) === "ID3" || (b[0] === 0xff && (b[1]! & 0xe0) === 0xe0 && (b[1]! & 0x06) !== 0);
  if (ext === ".aac") return b[0] === 0xff && (b[1]! & 0xf6) === 0xf0;
  if (ext === ".wav") return text(0, 4) === "RIFF" && text(8, 12) === "WAVE";
  if (ext === ".ogg" || ext === ".oga") return text(0, 4) === "OggS";
  if (ext === ".flac") return text(0, 4) === "fLaC";
  if (ext === ".webm") return starts(WEBM);
  if (ext === ".gif") return text(0, 4) === "GIF8";
  if (ext === ".png") return starts(PNG);
  if (ext === ".jpg" || ext === ".jpeg") return starts(JPEG);
  return new TextDecoder().decode(b.subarray(0, 4)) === "RIFF" && new TextDecoder().decode(b.subarray(8, 12)) === "WEBP";
}

/**
 * A folder the owner may allow: `~` expanded; it must exist and be a folder, and may be neither `/`, the home folder,
 * the app folder (or inside it) nor a folder that holds the app folder. Returns its real path.
 */
export function checkScreenshotDir(dir: string, o: ScreenshotOptions = {}): string {
  const home = o.home ?? (process.env.HOME || homedir());
  const abs = expandHome(dir, home);
  if (!abs || !isAbsolute(abs)) throw bad(`folder "${dir}" is not an absolute path`);
  let real: string;
  try {
    real = realpathSync.native(abs);
    if (!statSync(real).isDirectory()) throw bad(`"${dir}" is not a folder`);
  } catch (err) {
    if (err instanceof CliError) throw err;
    throw bad(`folder "${dir}" cannot be read (${errText(err)})`);
  }
  const app = realOr(o.appDir ?? appDir());
  if (real === sep || real === realOr(home)) throw bad(`"${dir}" is too wide: pick the folder the screenshots are saved in`);
  if (within(app, real) || within(real, app)) throw bad(`"${dir}" holds claude-manager's own files`);
  return real;
}

/** Reads `fd` to its end, at most `size` bytes. */
function readAll(fd: number, size: number): Uint8Array<ArrayBuffer> {
  const buf = new Uint8Array(size);
  let at = 0;
  while (at < size) {
    const n = readSync(fd, buf, at, size - at, at);
    if (n === 0) break;
    at += n;
  }
  return buf.subarray(0, at);
}

/** An allowed folder by real path; `own` marks the two default folders that sit inside the app folder on purpose. */
interface Root { dir: string; own: boolean }

/** The folders a send may come from: the owner's `dirs` plus, unless `o.defaults` is false, the default folders. */
function allowedRoots(dirs: readonly string[], app: string, o: ScreenshotOptions): Root[] {
  const roots: Root[] = [];
  const owner = (d: string, quiet: boolean) => {
    try {
      roots.push({ dir: checkScreenshotDir(d, o), own: false });
    } catch (err) {
      if (!quiet) o.log?.(`telegram: screenshot folder skipped: ${err instanceof Error ? err.message : String(err)}`);
    }
  };
  for (const d of dirs) owner(d, false);
  if (o.defaults === false) return roots;
  const failed = ensureScreenshotsDir(app);
  if (failed) o.log?.(`telegram: ${failed}`);
  const appReal = realOr(app);
  for (const d of [screenshotsDir(app), browserShotsDir(app)]) {
    const dir = realFolder(d);
    if (dir && within(appReal, dir)) roots.push({ dir, own: true }); // a link that leaves the app folder allows nothing
  }
  for (const p of o.projects ?? []) owner(p, true);
  return roots;
}

/** Checks and reads the screenshot `path` (absolute) against the allowed folders; throws a 400 CliError naming why. */
export function readScreenshot(path: string, dirs: readonly string[], o: ScreenshotOptions = {}): ScreenshotFile {
  if (typeof path !== "string" || !path || path.includes("\0") || path.length > PATH_MAX || !isAbsolute(path)) throw bad("give the absolute path of an image file");
  const app = o.appDir ?? appDir();
  const roots = allowedRoots(dirs, app, o); // first, so the shots folder exists for the next try even when this file is missing
  let real: string;
  try {
    if (lstatSync(path).isSymbolicLink()) throw bad("the path is a link; give the file itself");
    real = realpathSync.native(path);
  } catch (err) {
    if (err instanceof CliError) throw err;
    throw bad(`the file cannot be read (${errText(err)})`);
  }
  const ext = extname(real).toLowerCase();
  const mime = (o.audio ? AUDIO_MIME : o.video ? VIDEO_MIME : MIME)[ext];
  if (!mime) throw bad(o.audio ? `only ${SOUND_EXTS.join(", ")} files are sent as a sound` : o.video ? "only .mp4, .webm, .gif and .webp files are sent as a video" : "only .png, .jpg, .jpeg and .webp files are sent");
  if (!roots.length) throw bad("no folder is allowed: the default folders are off and the owner added none in Settings › Telegram");
  const root = roots.find((r) => within(r.dir, real));
  if (!root) throw bad(`the file is not inside an allowed folder; allowed: ${roots.map((r) => r.dir).join(", ")}${o.defaults === false ? "" : `; save shots in ${screenshotsDir(app)}`}`);
  if (!root.own && within(realOr(app), real)) throw bad("the file is inside claude-manager's own folder");
  if (isSecretPath(real, realOr(o.home ?? (process.env.HOME || homedir())), realOr(app))) throw bad("the file is in a folder that can hold secrets (.git, .ssh, .aws, the secrets store) or is a secret file");

  let fd: number;
  try {
    fd = openSync(real, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (err) {
    throw bad(`the file cannot be opened (${errText(err)})`);
  }
  let st: ReturnType<typeof fstatSync>, bytes: Uint8Array<ArrayBuffer>;
  try {
    st = fstatSync(fd);
    if (!st.isFile()) throw bad("not a regular file");
    if (st.nlink !== 1) throw bad("the file has more than one name (a hard link)");
    if (st.size === 0 || st.size > SCREENSHOT_MAX_BYTES) throw bad(`the file is empty or over ${SCREENSHOT_MAX_BYTES / 1024 / 1024} MB`);
    bytes = readAll(fd, st.size);
  } finally {
    closeSync(fd);
  }
  o.afterRead?.();
  let after: ReturnType<typeof statSync>;
  try {
    if (realpathSync.native(path) !== real) throw bad("the file moved while it was read");
    after = statSync(real);
  } catch (err) {
    if (err instanceof CliError) throw err;
    throw bad(`the file changed while it was read (${errText(err)})`);
  }
  if (after.dev !== st.dev || after.ino !== st.ino || bytes.length !== st.size) throw bad("the file changed while it was read");
  if (!magicMatches(ext, bytes)) throw bad(`the content is not a ${ext.slice(1)} ${o.video || o.audio ? "file" : "image"}`);
  return { real, name: real.split(sep).pop()!, mime, size: st.size, dev: st.dev, ino: st.ino, mtimeMs: st.mtimeMs, bytes };
}
