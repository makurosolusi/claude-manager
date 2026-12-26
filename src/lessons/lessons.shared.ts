import { readdirSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { lessonsPath, lessonText, prune, readLessons, readShared, writeLessons } from "./lessons.store.ts";
import { isSharedRole, type Lesson, type LessonsFile, SHARED_KEY } from "./lessons.types.ts";

// Host side: moves a shared role's lessons out of the project files into the shared one, and lets old ones drop out.

const SRC_MAX = 20;
const escaped = (s: string) => s.replace(/[^a-zA-Z0-9]/g, "-").toLowerCase();

/**
 * The folder a lessons file name (a lower-cased `projectKeyOf`) stands for, found on disk; undefined when it is gone.
 * The key alone does not say where the last part of the path begins (`my-app` or `my/app`).
 */
export function folderOfKey(key: string): string | undefined {
  const drive = /^([a-z])--/.exec(key);
  const walk = (dir: string, rest: string): string | undefined => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return undefined; // not a folder, or not readable: not on the way to the project
    }
    for (const name of names) {
      const part = escaped(name);
      if (rest === part) return join(dir, name);
      const found = rest.startsWith(`${part}-`) ? walk(join(dir, name), rest.slice(part.length + 1)) : undefined;
      if (found) return found;
    }
    return undefined;
  };
  if (drive) return walk(`${drive[1]}:\\`, key.slice(drive[0].length));
  return key.startsWith("-") ? walk("/", key.slice(1)) : undefined;
}

/** Folds one project lesson into the shared items; the same one again changes nothing, so a half-done move can rerun. */
function merge(items: Lesson[], l: Lesson): void {
  const t = items.find((x) => x.dedupe === l.dedupe);
  if (!t) return void items.push(l);
  const refs = new Set(t.src.map((s) => s.ref));
  const fresh = l.src.filter((s) => !refs.has(s.ref));
  t.src = [...t.src, ...fresh].slice(-SRC_MAX);
  t.hits = l.kind === "owner" ? Math.max(t.hits, l.hits) : t.hits + fresh.length;
  t.injected = Math.max(t.injected, l.injected);
  if (l.firstAt < t.firstAt) t.firstAt = l.firstAt;
  if (l.lastAt > t.lastAt) t.lastAt = l.lastAt;
  if (fresh.length && t.droppedAt) {
    delete t.droppedAt;
    delete t.dropped;
  }
}

/** Moves one project file's shared-role lessons: the shared file is written first, then they leave the project's. */
function move(key: string, file: LessonsFile, now: number): void {
  const mine = file.items.filter((l) => isSharedRole(l.role));
  if (!mine.length) return;
  const folder = folderOfKey(key);
  if (!folder) return; // its name can't be taken out of the texts: they stay, and still work for that project
  const shared = readShared();
  for (const l of mine) {
    const text = lessonText(l.text, basename(folder));
    merge(shared.items, { ...l, text, dedupe: l.kind === "owner" ? `${l.role}|owner|${text.toLowerCase()}` : l.dedupe });
  }
  writeLessons(SHARED_KEY, { ...shared, items: prune(shared.items, now) });
  writeLessons(key, { ...file, items: file.items.filter((l) => !isSharedRole(l.role)) });
}

/** The lessons tick's shared part: move what is still in project files, then drop what is due. Throws with the cause. */
export function sharedTick(now = Date.now()): void {
  const dir = dirname(lessonsPath(SHARED_KEY));
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => n.endsWith(".json") && n !== basename(lessonsPath(SHARED_KEY)));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
    throw new Error(`list lessons ${dir}: ${(err as Error).message}`, { cause: err });
  }
  for (const n of names) {
    const key = n.slice(0, -".json".length);
    const file = statSync(join(dir, n)).isFile() ? readLessons(key) : null;
    if (file) move(key, file, now);
  }
  const shared = readLessons(SHARED_KEY);
  if (!shared) return;
  const items = prune(shared.items, now);
  if (items.filter((l) => l.droppedAt).length !== shared.items.filter((l) => l.droppedAt).length || items.length !== shared.items.length) writeLessons(SHARED_KEY, { ...shared, items });
}
