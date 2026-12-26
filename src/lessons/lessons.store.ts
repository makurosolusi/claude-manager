import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { maskText } from "../claude/secret.mask.ts";
import {
  DROP_AGE_MS, DROP_MIN_SEEN, DROPPED_KEPT, isSharedRole, type Lesson, type LessonSignal, type LessonsFile, LESSON_TEXT_MAX, LESSON_TTL_MS,
  LESSONS_PER_ROLE, SHARED_KEY, SHARED_PER_ROLE,
} from "./lessons.types.ts";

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

/** The shared file, empty when there is none yet. Throws when it exists but can't be read, so a write never replaces it. */
export function readShared(): LessonsFile {
  const file = readLessons(SHARED_KEY);
  if (!file && existsSync(lessonsPath(SHARED_KEY))) throw new Error(`read shared lessons ${lessonsPath(SHARED_KEY)}: damaged or too big`);
  return file ?? emptyLessons();
}

/** Why a shared lesson leaves the active list by itself, or null. A learned one also expires unseen, like any role's. */
function dropReason(l: Lesson, now: number): Lesson["dropped"] | null {
  if (!l.pinned && now - Date.parse(l.lastAt) >= LESSON_TTL_MS) return "expired";
  const seen = l.injected >= DROP_MIN_SEEN || (l.passed ?? 0) >= DROP_MIN_SEEN;
  return !l.matchedAt && seen && now - Date.parse(l.firstAt) > DROP_AGE_MS ? "unmatched" : null;
}

/**
 * Drops learned lessons not seen for LESSON_TTL_MS, then keeps the pinned ones and the newest per role up to the role's
 * cap. A shared role's lessons are not removed: they are marked dropped, the newest DROPPED_KEPT kept.
 */
export function prune(items: Lesson[], now: number): Lesson[] {
  const at = new Date(now).toISOString();
  const perRole = new Map<string, number>();
  const live: Lesson[] = [];
  const dropped = items.filter((l) => l.droppedAt);
  const active = items.filter((l) => !l.droppedAt).sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.lastAt.localeCompare(a.lastAt) || b.hits - a.hits);
  for (const l of active) {
    const shared = isSharedRole(l.role);
    const why = shared ? dropReason(l, now) : !l.pinned && now - Date.parse(l.lastAt) >= LESSON_TTL_MS ? "expired" : null;
    const n = why ? 0 : (perRole.get(l.role) ?? 0) + 1;
    if (!why) perRole.set(l.role, n);
    const full = n > (shared ? SHARED_PER_ROLE : LESSONS_PER_ROLE);
    if (!why && !full) live.push(l);
    else if (shared) dropped.push({ ...l, droppedAt: at, dropped: why ?? "full" });
  }
  return [...live, ...dropped.sort((a, b) => b.droppedAt!.localeCompare(a.droppedAt!)).slice(0, DROPPED_KEPT)];
}

/** `text` with the project's folder name (any case, whole word, `-`/`_` or spaces) replaced by "the project". */
export function withoutProjectName(text: string, name: string): string {
  const parts = name.split(/[-_\s]+/).filter(Boolean).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!parts.length) return text;
  return text.replace(new RegExp(`(?<![\\w-])(?:the\\s+)?${parts.join("[-_\\s]+")}(?![\\w-])`, "gi"), "the project");
}

/** A lesson's text as stored: one line, masked, without `projectName` when given, at most LESSON_TEXT_MAX. */
export const lessonText = (text: string, projectName = ""): string =>
  withoutProjectName(maskText(text.replace(/\s+/g, " ").trim()).text, projectName).slice(0, LESSON_TEXT_MAX);

/**
 * Adds the owner's lesson (pinned, never expires, masked, cut to LESSON_TEXT_MAX) for a role (or `*`); returns it. A same
 * text for the same role is not added twice. A shared role's goes to the shared file without the project's name, and a
 * repeat adds a hit (and brings a dropped one back).
 */
export function addOwnerLesson(projectKey: string, role: string, text: string, now = new Date(), o: { from?: LessonSignal; projectName?: string } = {}): Lesson {
  const shared = isSharedRole(role);
  const key = shared ? SHARED_KEY : projectKey;
  const file = shared ? readShared() : readLessons(key) ?? emptyLessons();
  const clean = lessonText(text, shared ? o.projectName : "");
  const dedupe = `${role}|owner|${clean.toLowerCase()}`;
  const at = now.toISOString();
  let lesson = file.items.find((l) => l.dedupe === dedupe);
  if (lesson) {
    if (!shared) return lesson;
    lesson.hits++;
    lesson.lastAt = at;
    lesson.from ??= o.from;
    if (lesson.droppedAt) {
      delete lesson.droppedAt;
      delete lesson.dropped;
      lesson.firstAt = at;
    }
  } else {
    lesson = { id: `l-${now.getTime().toString(36)}${Math.random().toString(36).slice(2, 6)}`, role, kind: "owner", text: clean, dedupe, hits: 1, firstAt: at, lastAt: at, src: [{ type: "owner", ref: "owner" }], injected: 0, pinned: true, ...(shared && o.from ? { from: o.from } : {}) };
    file.items.push(lesson);
  }
  writeLessons(key, { ...file, items: prune(file.items, now.getTime()) });
  return lesson;
}

/** Removes the lesson with this id from the project and the shared file; false when neither has it. */
export function removeLesson(projectKey: string, id: string): boolean {
  let found = false;
  for (const key of [projectKey, SHARED_KEY]) {
    const file = readLessons(key);
    if (!file?.items.some((l) => l.id === id)) continue;
    writeLessons(key, { ...file, items: file.items.filter((l) => l.id !== id) });
    found = true;
  }
  return found;
}
