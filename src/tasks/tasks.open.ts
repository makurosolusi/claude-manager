import type { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { OPEN_STATUSES, type TaskPriority, type TaskStatus } from "./tasks.types.ts";

// A small snapshot of the open tasks (`<appDir>/tasks/open.json`) that the host's ticker rewrites when it changes. Hooks
// read it instead of opening tasks.db, so no hook carries sqlite. Type-only import above: this module loads no sqlite.

/** Most tasks kept per manager and per project. */
export const OPEN_PER_KEY = 50;
/** Most open tasks the writer reads from the store in one pass. */
const OPEN_READ_MAX = 2000;

/** `tg`: promised in a Telegram conversation (the task has an origin); the resume capsule lists those. */
export interface OpenTask { id: number; title: string; status: TaskStatus; priority: TaskPriority; tg?: true }
/** `projects` is keyed by the lower-cased project key: the same folder reaches tasks.db and the brain with different case on macOS. */
export interface OpenSnapshot { v: 1; managers: Record<string, OpenTask[]>; projects: Record<string, OpenTask[]> }

export const openSnapshotPath = () => join(appDir(), "tasks", "open.json");

/** The snapshot as JSON: open tasks, most recently updated first, ≤ OPEN_PER_KEY per manager and per project. */
export function buildOpenSnapshot(db: Database): string {
  const rows = db.query<OpenTask & { managerId: string | null; project: string; origin: string | null }, []>(
    `SELECT id, title, status, priority, manager_id AS managerId, project, origin FROM tasks WHERE status IN (${OPEN_STATUSES.map((s) => `'${s}'`).join(",")})
     ORDER BY updated_at DESC, id DESC LIMIT ${OPEN_READ_MAX}`).all();
  const snap: OpenSnapshot = { v: 1, managers: {}, projects: {} };
  const add = (into: Record<string, OpenTask[]>, key: string | null, t: OpenTask) => {
    if (!key) return;
    const list = (into[key] ??= []);
    if (list.length < OPEN_PER_KEY) list.push(t);
  };
  for (const r of rows) {
    const t: OpenTask = { id: r.id, title: r.title, status: r.status, priority: r.priority, ...(r.origin ? { tg: true as const } : {}) };
    add(snap.managers, r.managerId, t);
    add(snap.projects, r.project.toLowerCase(), t);
  }
  return JSON.stringify(snap);
}

/** Rewrites the snapshot (atomic, 0600) when `db` says something new; `last` is the text written before. Returns the text now on disk. */
export function writeOpenSnapshot(db: Database, last: string | null, path = openSnapshotPath()): string {
  const text = buildOpenSnapshot(db);
  if (text === last) return text;
  assertTestWriteSafe(path);
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    chmodSync(dirname(path), 0o700);
    writeFileSync(tmp, `${text}\n`, { mode: 0o600 });
    renameSync(tmp, path);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new Error(`write open tasks snapshot ${path}: ${(err as Error).message}`, { cause: err });
  }
  return text;
}

/** The snapshot, or null when the host has not written one (or it is not a v1 file). */
export function readOpenSnapshot(path = openSnapshotPath()): OpenSnapshot | null {
  if (!existsSync(path)) return null;
  try {
    const j = JSON.parse(readFileSync(path, "utf8")) as Partial<OpenSnapshot> | null;
    return j && j.v === 1 && j.managers && j.projects ? (j as OpenSnapshot) : null;
  } catch {
    return null; // a torn or foreign file: the host rewrites it on its next change
  }
}

/** Titles of a manager's open tasks (`by: "managers"`) or a project's (`"projects"`), at most `max`; [] without a snapshot. */
export function openTitles(by: "managers" | "projects", key: string, max = OPEN_PER_KEY): string[] {
  return (readOpenSnapshot()?.[by][by === "projects" ? key.toLowerCase() : key] ?? []).slice(0, max).map((t) => t.title);
}
