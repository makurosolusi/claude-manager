import { existsSync, readFileSync, statSync } from "node:fs";
import { spawnLogPath } from "../roles/spawn.context.ts";
import { readLessons, writeLessons } from "./lessons.store.ts";
import { isSharedRole, type LessonsFile, SHARED_KEY } from "./lessons.types.ts";

// Host side: folds the lesson ids the SubagentStart hook logged (spawn.jsonl, ids only) into each lesson's `injected` and
// first `injectedAt`, so a later hit (lessons.learn `addHit`) shows whether the lesson stopped the mistake.

/** A spawn log file bigger than this is skipped (the hook rolls it at 1 MB). */
const SPAWN_LOG_MAX_BYTES = 2 * 1024 * 1024;

/** `matchedIds` is logged for a shared role whose brief was read: its lessons that share a word with that brief. */
export interface SpawnLine { at: string; project: string; lessonIds: string[]; role?: string; matchedIds?: string[] }

const parse = (raw: string): SpawnLine | null => {
  try {
    const l = JSON.parse(raw) as Partial<SpawnLine>;
    return typeof l.at === "string" && typeof l.project === "string" && l.project && Array.isArray(l.lessonIds) && l.lessonIds.length ? (l as SpawnLine) : null;
  } catch {
    return null; // a torn last line: the next tick reads it whole
  }
};

/** The spawn lines that carry lesson ids, from the rolled log and the current one. */
export function readSpawnLines(path = spawnLogPath()): SpawnLine[] {
  const out: SpawnLine[] = [];
  for (const p of [`${path}.1`, path]) {
    if (!existsSync(p) || statSync(p).size > SPAWN_LOG_MAX_BYTES) continue;
    for (const raw of readFileSync(p, "utf8").split("\n")) {
      const l = raw.includes('"lessonIds"') ? parse(raw) : null;
      if (l) out.push(l);
    }
  }
  return out;
}

/** Folds the spawn lines newer than `cursor.spawn` into one project's file; an id no longer in the file is ignored. */
export function foldSpawns(file: LessonsFile, lines: SpawnLine[]): { file: LessonsFile; changed: boolean } {
  const from = file.cursor.spawn ?? 0;
  let cursor = from;
  const items = file.items.map((l) => ({ ...l }));
  for (const s of lines) {
    const at = Date.parse(s.at);
    if (!(at > from)) continue;
    cursor = Math.max(cursor, at);
    for (const id of s.lessonIds) {
      const l = items.find((x) => x.id === id);
      if (!l) continue;
      l.injected++;
      l.injectedAt ??= s.at;
    }
    if (!s.role || !isSharedRole(s.role) || !s.matchedIds) continue;
    for (const l of items) {
      if (l.role !== s.role || l.droppedAt || Date.parse(l.firstAt) > at) continue;
      if (s.matchedIds.includes(l.id)) l.matchedAt = s.at;
      if (!s.lessonIds.includes(l.id)) l.passed = (l.passed ?? 0) + 1;
    }
  }
  return cursor === from ? { file, changed: false } : { file: { ...file, items, cursor: { ...file.cursor, spawn: cursor } }, changed: true };
}

/** Folds every project's new spawn lines and writes the files that changed; returns the projects written. */
export function foldSpawnsAll(lines: SpawnLine[]): string[] {
  const byProject = new Map<string, SpawnLine[]>();
  for (const s of lines) byProject.set(s.project.toLowerCase(), [...(byProject.get(s.project.toLowerCase()) ?? []), s]);
  const written: string[] = [];
  byProject.set(SHARED_KEY, lines); // shared lessons count spawns of every project
  for (const [project, ls] of byProject) {
    const file = readLessons(project);
    if (!file) continue; // ids without a lessons file: it was removed, nothing to count
    const r = foldSpawns(file, ls);
    if (!r.changed) continue;
    writeLessons(project, r.file);
    written.push(project);
  }
  return written;
}

let lastSpawnLog = 0;

/** Folds the spawn log when it changed since the last call (lessons tick). Throws with the cause; the tick logs it. */
export function foldSpawnsTick(path = spawnLogPath()): void {
  const m = existsSync(path) ? statSync(path).mtimeMs : 0;
  if (!m || m === lastSpawnLog) return;
  foldSpawnsAll(readSpawnLines(path));
  lastSpawnLog = m;
}
