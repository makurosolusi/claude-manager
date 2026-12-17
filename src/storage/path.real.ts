import { lstatSync, readlinkSync, writeFileSync } from "node:fs";
import { isAbsolute, parse, resolve, sep } from "node:path";

// Every path resolution goes through here (a test forbids realpathSync elsewhere in src/). Both of Bun's
// realpathSync variants open() the path, JS and `.native` alike, and some opens never return: an autofs trigger such
// as /home mounts on open, and a privacy-protected folder waits on a TCC prompt. Either froze the host's main thread.
// So this walks the path one segment at a time with lstat and readlink only, like /bin/realpath, never opening it.

/** Symlinks followed in one resolution before giving up with ELOOP (macOS MAXSYMLINKS is 32; Linux allows 40). */
const MAX_SYMLINKS = 40;

let breadcrumb: string | null = null;

/**
 * Host process only: before each resolution, overwrites `file` with the time and path. The call itself can block
 * forever, so the path must already be on disk when it does; `host-wedge` reads it back. Pass null to stop.
 */
export function trackRealPaths(file: string | null): void {
  breadcrumb = file;
}

/**
 * macOS privacy-protected folders (other apps' data). Any lookup inside them waits on a privacy (TCC) decision that a
 * background service can never get, so it blocks forever; the host froze on ~/Library/Containers/<app>/Data.
 */
const PROTECTED = /\/Library\/(Containers|Group Containers|Mobile Documents)\//;

/**
 * macOS autofs trigger points: even an lstat on them can start a mount that never returns (the suite hung on /home).
 * macOS only: on Linux /home is an ordinary folder (the owner's own home on a VPS), so guarding it made every folder
 * under /home answer "unavailable".
 */
const AUTOFS = /^(\/home|\/net|\/Network|\/System\/Volumes\/Data\/home)(\/|$)/;

/** True when resolving `p` would touch a privacy-protected folder; such a path is used as given, never looked up. */
export const isProtectedPath = (p: string): boolean => PROTECTED.test(`${p}/`);

/** True for a path that is never looked up: privacy-protected folders, and on macOS the autofs trigger points. */
export const neverLookUp = (p: string, platform: NodeJS.Platform = process.platform): boolean =>
  isProtectedPath(p) || (platform === "darwin" && AUTOFS.test(p));

/** A path's parts after its root; Windows takes either slash. */
const partsOf = (p: string): string[] => p.slice(parse(p).root.length).split(sep === "/" ? "/" : /[\\/]/).filter(Boolean);
/** A path's root without its trailing separator: "" for "/", "C:" for "C:\". */
const rootOf = (p: string): string => parse(p).root.replace(/[\\/]+$/, "");

const fsError = (code: string, text: string, p: string): NodeJS.ErrnoException =>
  Object.assign(new Error(`${code}: ${text}, realpath '${p}'`), { code, syscall: "realpath", path: p });

/** Canonical path of `p` via lstat and readlink per segment; a never-look-up prefix is kept with the rest unresolved. */
function resolveSegments(p: string): string {
  // The input is normalized lexically first, as both realpathSync variants do; a link target's ".." is taken physically.
  const full = resolve(p);
  const queue = partsOf(full);
  if (/[\\/]$/.test(p)) queue.push("."); // "file/" must be a directory, as in realpath(3)
  let out = rootOf(full); // resolved prefix, symlink-free, without a trailing separator
  let links = 0;
  while (queue.length) {
    const seg = queue.shift()!;
    if (seg === ".") continue;
    if (seg === "..") {
      if (out.includes(sep)) out = out.slice(0, out.lastIndexOf(sep)); // `out` is real, so its lexical parent is too
      continue;
    }
    const next = `${out}${sep}${seg}`;
    if (neverLookUp(next)) return [next, ...queue.filter((s) => s !== ".")].join(sep);
    const st = lstatSync(next);
    if (st.isSymbolicLink()) {
      if (++links > MAX_SYMLINKS) throw fsError("ELOOP", "too many symbolic links encountered", p);
      const target = readlinkSync(next);
      if (isAbsolute(target)) out = rootOf(target);
      queue.unshift(...partsOf(target));
      continue;
    }
    if (queue.length && !st.isDirectory()) throw fsError("ENOTDIR", "not a directory", p);
    out = next;
  }
  return out.includes(sep) ? out : out + sep; // a bare root keeps its separator
}

/** Resolves `p` to its canonical path (symlinks followed) without opening it; throws like fs.realpathSync (ENOENT). */
export function realPath(p: string): string {
  if (neverLookUp(p)) return p;
  if (breadcrumb) {
    try {
      // The caller's frames, so a freeze names who asked, not only the path.
      const caller = (new Error().stack ?? "").split("\n").slice(2, 5).map((l) => l.trim()).join(" < ");
      writeFileSync(breadcrumb, `${new Date().toISOString()} ${p}\n${caller}\n`);
    } catch (err) {
      // A diagnostic must never break the resolution it describes; stop writing rather than fail every call.
      breadcrumb = null;
      console.error(`realpath breadcrumb disabled: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return resolveSegments(p);
}

/** Like realPath, but a path that cannot be resolved (missing, no access) comes back as given. */
export function realPathOr(p: string): string {
  try {
    return realPath(p);
  } catch {
    return p; // callers compare by the name as given when the path is gone
  }
}
