import { opendir, lstat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, sep } from "node:path";

/** Limits for one walk; hitting any of them stops the walk and marks the result partial. */
export interface WalkCaps { maxDepth: number; maxEntries: number; maxMs: number }
/** Result of one walk: allocated bytes, non-directory entries, and why it is partial (if it is). */
export interface WalkResult { bytes: number; files: number; partial: boolean; reason: string | null; newestMtimeMs: number | null; oldestMtimeMs: number | null }

export const DEFAULT_WALK_CAPS: WalkCaps = { maxDepth: 16, maxEntries: 1_000_000, maxMs: 60_000 };
/** lstat calls in flight at once. */
const STAT_CONCURRENCY = 16;
/** The walker yields to the event loop after this many entries. */
const YIELD_EVERY = 1000;
/** st_blocks is always in 512-byte units, whatever the filesystem block size. */
const BLOCK_BYTES = 512;

/** Path for the browser: the home dir becomes `~`, so absolute home paths never leave the server. */
export function displayPath(path: string): string {
  const home = process.env.HOME || homedir();
  if (path === home) return "~";
  return path.startsWith(home + sep) ? `~${path.slice(home.length)}` : path;
}

/** Free text for the browser: every occurrence of the home dir becomes `~`. */
export function maskHome(text: string): string {
  const home = process.env.HOME || homedir();
  return home.length > 1 ? text.split(home).join("~") : text;
}

// ponytail: async walk on the main thread; move to a Worker if a >1M-entry scan pushes route latency over 100 ms.
/** Sums allocated bytes under `root` without following symlinks (a link counts as itself). Never throws. */
export async function walkSize(root: string, caps: WalkCaps = DEFAULT_WALK_CAPS, signal?: AbortSignal): Promise<WalkResult> {
  const out: WalkResult = { bytes: 0, files: 0, partial: false, reason: null, newestMtimeMs: null, oldestMtimeMs: null };
  const started = performance.now();
  let entries = 0;
  let halted = false;
  // Soft limits (depth, unreadable) keep walking; hard ones (time, entries, abort) end it. A hard reason wins the report.
  const stop = (reason: string, hard = false) => {
    out.partial = true;
    if (hard) { halted = true; out.reason = reason; } else out.reason ??= reason;
  };
  const stopped = () => {
    if (halted) return true;
    if (signal?.aborted) stop("aborted", true);
    else if (performance.now() - started > caps.maxMs) stop(`time cap ${caps.maxMs} ms`, true);
    else if (entries > caps.maxEntries) stop(`entry cap ${caps.maxEntries}`, true);
    return halted;
  };
  const add = (st: { blocks: number; size: number; mtimeMs: number; isDirectory(): boolean }) => {
    out.bytes += st.blocks > 0 ? st.blocks * BLOCK_BYTES : st.size;
    if (st.isDirectory()) return;
    out.files++;
    out.newestMtimeMs = Math.max(out.newestMtimeMs ?? st.mtimeMs, st.mtimeMs);
    out.oldestMtimeMs = Math.min(out.oldestMtimeMs ?? st.mtimeMs, st.mtimeMs);
  };

  let rootStat;
  try {
    rootStat = await lstat(root);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") stop(`unreadable: ${(e as NodeJS.ErrnoException).code ?? "error"}`);
    return out;
  }
  add(rootStat);
  const stack: { path: string; depth: number }[] = rootStat.isDirectory() ? [{ path: root, depth: 0 }] : [];
  while (stack.length > 0 && !stopped()) {
    const dir = stack.pop()!;
    const names: string[] = [];
    try {
      for await (const d of await opendir(dir.path)) names.push(d.name);
    } catch {
      // Permission or a vanished dir: the size is a lower bound, which the flag says.
      stop("unreadable entries");
      continue;
    }
    for (let i = 0; i < names.length && !stopped(); i += STAT_CONCURRENCY) {
      const batch = names.slice(i, i + STAT_CONCURRENCY);
      const stats = await Promise.all(batch.map((n) => lstat(join(dir.path, n)).then((st) => ({ n, st }), () => null)));
      for (const r of stats) {
        if (!r) { stop("unreadable entries"); continue; }
        entries++;
        add(r.st);
        if (!r.st.isDirectory()) continue;
        if (dir.depth + 1 > caps.maxDepth) stop(`depth cap ${caps.maxDepth}`);
        else stack.push({ path: join(dir.path, r.n), depth: dir.depth + 1 });
      }
      if (Math.floor(entries / YIELD_EVERY) !== Math.floor((entries - batch.length) / YIELD_EVERY)) await new Promise((r) => setImmediate(r));
    }
  }
  return out;
}
