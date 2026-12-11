import { watch, type FSWatcher } from "node:fs";
import { sep } from "node:path";

// One recursive fs.watch per project folder, shared by every subscriber (phase 4 decision 6): bursts become one batch.

export const WATCH_DEBOUNCE_MS = 150;
/** A burst that never goes quiet is still reported this often. */
export const WATCH_MAX_WAIT_MS = 1000;
export const MAX_WATCH_PATHS = 200;
export const IGNORED_DIRS: ReadonlySet<string> = new Set([".git", "node_modules", "dist", ".next", "build", ".turbo"]);

type Callback = (paths: string[], overflow: boolean) => void;
interface Entry { watcher: FSWatcher | null; subs: Set<Callback>; pending: Set<string>; timer: ReturnType<typeof setTimeout> | null; firstAt: number }
const entries = new Map<string, Entry>();

const ignored = (rel: string) => rel.split(/[\\/]+/).some((s) => IGNORED_DIRS.has(s));

function flush(e: Entry) {
  e.timer = null;
  e.firstAt = 0;
  const all = [...e.pending];
  e.pending.clear();
  if (all.length === 0) return;
  for (const cb of e.subs) cb(all.slice(0, MAX_WATCH_PATHS), all.length > MAX_WATCH_PATHS);
}

/** Calls `cb(paths relative to root, overflow)` once per burst of changes; returns `off`. The watcher closes with its last subscriber. */
export function watchRoot(root: string, cb: Callback): () => void {
  let e = entries.get(root);
  if (!e) {
    const fresh: Entry = { watcher: null, subs: new Set(), pending: new Set(), timer: null, firstAt: 0 };
    e = fresh;
    entries.set(root, fresh);
    try {
      fresh.watcher = watch(root, { recursive: true }, (_event, name) => {
        const rel = name == null ? "" : String(name).split(sep).join("/");
        if (!rel || ignored(rel)) return;
        fresh.pending.add(rel);
        const now = Date.now();
        fresh.firstAt ||= now;
        if (fresh.timer) clearTimeout(fresh.timer); // trailing debounce: the batch goes out once the burst is quiet
        fresh.timer = setTimeout(() => flush(fresh), Math.min(WATCH_DEBOUNCE_MS, Math.max(0, fresh.firstAt + WATCH_MAX_WAIT_MS - now)));
      });
      fresh.watcher.on("error", (err) => console.warn(`workspace: file watcher for ${root} stopped: ${err.message}; no file events for it`));
    } catch (err) {
      console.warn(`workspace: cannot watch ${root}: ${(err as Error).message}; no file events for it`);
    }
  }
  const entry = e;
  entry.subs.add(cb);
  return () => {
    if (!entry.subs.delete(cb) || entry.subs.size > 0) return;
    if (entry.timer) clearTimeout(entry.timer);
    entry.watcher?.close();
    entries.delete(root);
  };
}

/** Test seam: how many roots are watched right now. */
export const watchedRoots = () => entries.size;
