import type { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { redactSecrets } from "../policy/secret.redact.ts";
import { OPEN_STATUSES, type TaskPriority, type TaskStatus } from "./tasks.types.ts";

// A small snapshot of the open tasks (`<appDir>/tasks/open.json`) that the host's ticker rewrites when it changes. Hooks
// read it instead of opening tasks.db, so no hook carries sqlite. Type-only import above: this module loads no sqlite.

/** Most tasks kept per manager and per project. */
export const OPEN_PER_KEY = 50;
/** Most open tasks the writer reads from the store in one pass. */
const OPEN_READ_MAX = 2000;

/** His last messages kept per manager; those he sent that nobody filed yet are kept as well. */
export const ORDERS_PER_KEY = 8;

/** `tg`: promised in a Telegram conversation (the task has an origin); the resume capsule lists those. `req`: a request of the owner. */
export interface OpenTask { id: number; title: string; status: TaskStatus; priority: TaskPriority; tg?: true; req?: true }
export interface OpenQuestion { id: number; text: string }
/** A message of the owner, secrets masked, as task_inbox holds it (cut at INBOX_TEXT_MAX). `unfiled`: it is no task yet. */
export interface OwnerOrder { uuid: string; at: number; text: string; unfiled?: true }
/**
 * `projects` is keyed by the lower-cased project key: the same folder reaches tasks.db and the brain with different case on macOS.
 * `questions` and `orders` are keyed by manager, oldest first; absent in a file from before them, or when their table could not be read.
 */
export interface OpenSnapshot { v: 1; managers: Record<string, OpenTask[]>; projects: Record<string, OpenTask[]>; questions?: Record<string, OpenQuestion[]>; orders?: Record<string, OwnerOrder[]> }

export const openSnapshotPath = () => join(appDir(), "tasks", "open.json");

const byManager = <T extends { managerId: string }>(rows: T[]): Record<string, Omit<T, "managerId">[]> => {
  const out: Record<string, Omit<T, "managerId">[]> = {};
  for (const { managerId, ...r } of rows) (out[managerId] ??= []).push(r);
  return out;
};

const questionsOf = (db: Database) => byManager(db.query<{ managerId: string; id: number; text: string }, []>(
  `SELECT manager_id AS managerId, id, text FROM owner_questions WHERE state = 'open' ORDER BY asked_at, id LIMIT ${OPEN_READ_MAX}`).all().map((q) => ({ ...q, text: redactSecrets(q.text) })));

const ordersOf = (db: Database) => byManager(db.query<{ managerId: string; uuid: string; at: number; text: string; state: string }, []>(
  `SELECT manager_id AS managerId, msg_uuid AS uuid, at, text, state FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY manager_id ORDER BY at DESC, id DESC) AS n
     FROM task_inbox WHERE channel IN ('web', 'telegram') AND text NOT LIKE '[claude-manager]%')
   WHERE n <= ${ORDERS_PER_KEY} OR state = 'open' ORDER BY at DESC, id DESC LIMIT ${OPEN_READ_MAX}`).all().reverse()
  .map(({ state, ...o }) => ({ ...o, text: redactSecrets(o.text), ...(state === "open" ? { unfiled: true as const } : {}) })));

/** Parts whose failure was told already: the ticker comes by every few seconds. */
const told = new Set<string>();
/** `read()`, or undefined with one stderr line per process when it fails: the open tasks never wait for the newer parts. */
function optional<T>(what: string, read: () => T): T | undefined {
  try {
    return read();
  } catch (err) {
    if (!told.has(what)) process.stderr.write(`claude-manager: ${what} left out of the open tasks snapshot (${(err as Error).message})\n`);
    told.add(what);
    return undefined;
  }
}

/** The snapshot as JSON: open tasks, most recently updated first, ≤ OPEN_PER_KEY per manager and per project (a manager's owner requests are all kept), with its open questions and the owner's last messages. */
export function buildOpenSnapshot(db: Database): string {
  // Read with the requests first, so no long list of other tasks pushes one past the limit; then newest first.
  const rows = db.query<OpenTask & { managerId: string | null; project: string; origin: string | null; kind: string | null; updatedAt: number }, []>(
    `SELECT id, title, status, priority, manager_id AS managerId, project, origin, kind, updated_at AS updatedAt FROM tasks WHERE status IN (${OPEN_STATUSES.map((s) => `'${s}'`).join(",")})
     ORDER BY kind IS 'request' DESC, updated_at DESC, id DESC LIMIT ${OPEN_READ_MAX}`).all().sort((a, b) => b.updatedAt - a.updatedAt || b.id - a.id);
  const snap: OpenSnapshot = { v: 1, managers: {}, projects: {}, questions: optional("open questions", () => questionsOf(db)), orders: optional("the owner's messages", () => ordersOf(db)) };
  const add = (into: Record<string, OpenTask[]>, key: string | null, t: OpenTask, always = false) => {
    if (!key) return;
    const list = (into[key] ??= []);
    if (always || list.length < OPEN_PER_KEY) list.push(t);
  };
  for (const r of rows) {
    const t: OpenTask = { id: r.id, title: r.title, status: r.status, priority: r.priority, ...(r.origin ? { tg: true as const } : {}), ...(r.kind === "request" ? { req: true as const } : {}) };
    add(snap.managers, r.managerId, t, t.req);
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
