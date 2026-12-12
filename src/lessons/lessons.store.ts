import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { maskText } from "../claude/secret.mask.ts";
import { type Lesson, type LessonsFile, LESSON_TEXT_MAX, LESSON_TTL_MS, LESSONS_PER_ROLE } from "./lessons.types.ts";

// The lessons file: written by the host and the CLI (atomic, 0600), read by the hook with a bounded read.

/** The most bytes read from a lessons file; a bigger one is treated as damaged. */
const READ_MAX_BYTES = 256 * 1024;

export const emptyLessons = (): LessonsFile => ({ v: 1, items: [], cursor: { track: 0 } });

/** `<appDir>/lessons/<projectKey>.json`; the key is lower-cased like the open-tasks snapshot and cut to a safe file name. */
export const lessonsPath = (projectKey: string): string => join(appDir(), "lessons", `${projectKey.toLowerCase().replace(/[^a-z0-9._-]/g, "-")}.json`);

/** The file, or null when missing, too big or not a v1 file. Never throws (the hook calls it). */
export function readLessons(projectKey: string, path = lessonsPath(projectKey)): LessonsFile | null {
  try {
    if (!existsSync(path) || statSync(path).size > READ_MAX_BYTES) return null;
    const fd = openSync(path, "r");
    try {
      const buf = Buffer.alloc(READ_MAX_BYTES);
      const n = readSync(fd, buf, 0, READ_MAX_BYTES, 0);
      const f = JSON.parse(buf.toString("utf8", 0, n)) as LessonsFile;
      return f?.v === 1 && Array.isArray(f.items) ? f : null;
    } finally {
      closeSync(fd);
    }
  } catch {
    return null; // a torn or foreign file: no lessons, the spawn goes on without them
  }
}

/** Writes the file atomically with mode 0600. Throws with the path. */
export function writeLessons(projectKey: string, file: LessonsFile, path = lessonsPath(projectKey)): void {
  assertTestWriteSafe(path);
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    chmodSync(dirname(path), 0o700);
    writeFileSync(tmp, `${JSON.stringify(file)}\n`, { mode: 0o600 });
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new Error(`write lessons ${path}: ${(err as Error).message}`, { cause: err });
  }
}

/** Drops learned lessons not seen for LESSON_TTL_MS, then keeps the pinned ones and the newest per role up to LESSONS_PER_ROLE. */
export function prune(items: Lesson[], now: number): Lesson[] {
  const live = items.filter((l) => l.pinned || now - Date.parse(l.lastAt) < LESSON_TTL_MS);
  const perRole = new Map<string, number>();
  return [...live].sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.lastAt.localeCompare(a.lastAt) || b.hits - a.hits).filter((l) => {
    const n = (perRole.get(l.role) ?? 0) + 1;
    perRole.set(l.role, n);
    return n <= LESSONS_PER_ROLE;
  });
}

/** Adds the owner's lesson (pinned, never expires, masked, cut to LESSON_TEXT_MAX) for a role (or `*`); returns it. A same text for the same role is not added twice. */
export function addOwnerLesson(projectKey: string, role: string, text: string, now = new Date()): Lesson {
  const file = readLessons(projectKey) ?? emptyLessons();
  const clean = maskText(text.replace(/\s+/g, " ").trim()).text.slice(0, LESSON_TEXT_MAX);
  const dedupe = `${role}|owner|${clean.toLowerCase()}`;
  const have = file.items.find((l) => l.dedupe === dedupe);
  if (have) return have;
  const at = now.toISOString();
  const lesson: Lesson = { id: `l-${now.getTime().toString(36)}${Math.random().toString(36).slice(2, 6)}`, role, kind: "owner", text: clean, dedupe, hits: 1, firstAt: at, lastAt: at, src: [{ type: "owner", ref: "owner" }], injected: 0, pinned: true };
  file.items.push(lesson);
  writeLessons(projectKey, { ...file, items: prune(file.items, now.getTime()) });
  return lesson;
}

/** Removes the lesson with this id; false when there is none. */
export function removeLesson(projectKey: string, id: string): boolean {
  const file = readLessons(projectKey);
  if (!file?.items.some((l) => l.id === id)) return false;
  writeLessons(projectKey, { ...file, items: file.items.filter((l) => l.id !== id) });
  return true;
}
