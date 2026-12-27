import type { Database } from "bun:sqlite";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { appDir, assertTestWriteSafe } from "../app.paths.ts";
import { projectRootOf } from "../host/pins.ts";
import { redactSecrets } from "../policy/secret.redact.ts";
import { neverLookUp } from "../storage/path.real.ts";
import { sameFolder } from "../storage/path.same.ts";
import { allHanging, countsOf, placed, type HangCounts, type HangRow, type Turn } from "./tasks.hanging.ts";
import { OPEN_STATUSES, type TaskPriority, type TaskStatus } from "./tasks.types.ts";

// A small snapshot of the open tasks (`<appDir>/tasks/open.json`) that the host's ticker rewrites when it changes. Hooks
// read it instead of opening tasks.db, so no hook carries sqlite: the readers here run no query.

/** How long a list material (documents, notes) still fills up. */
export const OPEN_PER_KEY = 50;
/** Most rows of real work kept per manager and per project; owner requests are kept beyond it. */
export const OPEN_WORK_MAX = 200;
/** Most open questions and owner messages the writer reads from the store in one pass. */
const OPEN_READ_MAX = 2000;

/** His last messages kept per manager; those he sent that nobody filed yet are kept as well. */
export const ORDERS_PER_KEY = 8;

/** `tg`: promised in a Telegram conversation (the task has an origin); the resume capsule lists those. `req`: a request of the owner. */
/** `turn`, `pos`, `of` as hangingOf says them for this list; absent in a file from before them. */
export interface OpenTask { id: number; title: string; status: TaskStatus; priority: TaskPriority; tg?: true; req?: true; turn?: Turn; pos?: number; of?: number }
export interface PerKey<T> { managers: Record<string, T>; projects: Record<string, T> }
export interface OpenQuestion { id: number; text: string }
/** A message of the owner, secrets masked, as task_inbox holds it (cut at INBOX_TEXT_MAX). `unfiled`: it is no task yet. */
export interface OwnerOrder { uuid: string; at: number; text: string; unfiled?: true }
/**
 * `projects` is keyed by the board's project key as it is; `openTitles` finds the key of a folder that is spelled another way.
 * `questions` and `orders` are keyed by manager, oldest first; absent in a file from before them, or when their table could not be read.
 */
export interface OpenSnapshot {
  v: 1;
  managers: Record<string, OpenTask[]>;
  projects: Record<string, OpenTask[]>;
  /** A merged project key and the one its rows went to. Absent in a file from before it, whose `projects` keys are in lower case. */
  aliases?: Record<string, string>;
  /** The folder each key of `projects` was made from; a key whose folder is not known has no entry. Absent in a file from before it. */
  folders?: Record<string, string>;
  /** Of every open row of a key, also those left out of its list. */
  counts?: PerKey<HangCounts>;
  /** How many rows each list left out; a key with none has no entry. */
  cut?: PerKey<number>;
  questions?: Record<string, OpenQuestion[]>;
  orders?: Record<string, OwnerOrder[]>;
}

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

interface Extra { id: number; project: string; cwd: string; origin: string | null; kind: string | null }

const aliasesOf = (db: Database): Record<string, string> =>
  Object.fromEntries(db.query<{ alias: string; key: string }, []>("SELECT alias, key FROM project_keys ORDER BY alias").all().map((r) => [r.alias, r.key]));

/** Per project key the folder it was made from, of its oldest row that tells: a folder that is gone can answer with one above it. */
function foldersOf(rows: Iterable<Extra>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const { project, cwd } of rows) {
    if (out[project] !== undefined || neverLookUp(cwd)) continue;
    const root = projectRootOf(cwd);
    if (root.replace(/[^a-zA-Z0-9]/g, "-").toLowerCase() === project.toLowerCase()) out[project] = root;
  }
  return out;
}

/**
 * The snapshot as JSON: per manager and per project the open rows as hangingOf orders them, with its open questions and the
 * owner's last messages. Real work is kept up to OPEN_WORK_MAX (owner requests always); material only fills up to OPEN_PER_KEY.
 */
export function buildOpenSnapshot(db: Database): string {
  const { rows, extras } = db.transaction(() => ({
    rows: allHanging(db, Date.now()).rows,
    extras: new Map(db.query<Extra, []>(`SELECT id, project, cwd, origin, kind FROM tasks WHERE status IN (${OPEN_STATUSES.map((s) => `'${s}'`).join(",")}) ORDER BY id`).all().map((e) => [e.id, e])),
  }))();
  const lists: PerKey<HangRow[]> = { managers: {}, projects: {} };
  for (const r of rows) {
    if (r.managerId) (lists.managers[r.managerId] ??= []).push(r);
    (lists.projects[extras.get(r.id)!.project] ??= []).push(r);
  }
  const counts: PerKey<HangCounts> = { managers: {}, projects: {} };
  const cut: PerKey<number> = { managers: {}, projects: {} };
  const snap: OpenSnapshot = {
    v: 1, managers: {}, projects: {}, aliases: optional("merged project keys", () => aliasesOf(db)), folders: optional("project folders", () => foldersOf(extras.values())), counts, cut,
    questions: optional("open questions", () => questionsOf(db)), orders: optional("the owner's messages", () => ordersOf(db)),
  };
  for (const by of ["managers", "projects"] as const) {
    for (const [key, list] of Object.entries(lists[by])) {
      const kept: OpenTask[] = (snap[by][key] = []);
      for (const r of placed(list)) {
        if (r.turn === "material" ? kept.length >= OPEN_PER_KEY : kept.length >= OPEN_WORK_MAX && r.kind !== "request") continue;
        const { origin, kind } = extras.get(r.id)!;
        kept.push({ id: r.id, title: r.title, status: r.status, priority: r.priority, turn: r.turn, pos: r.pos, of: r.of, ...(origin ? { tg: true as const } : {}), ...(kind === "request" ? { req: true as const } : {}) });
      }
      counts[by][key] = countsOf(list);
      if (list.length > kept.length) cut[by][key] = list.length - kept.length;
    }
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

/**
 * The key the snapshot has for a reader's project, as `canonKey` picks the board's: the winner a merged key went into, else the one
 * that differs in letter case only and whose folder is proven to be the reader's `cwd`, `key` itself first. Two folders may differ in
 * just that (`My App`, `my-app`), and the first typed `my app` has the key of the second, so without a proof it stays `key`.
 */
function projectIn(snap: OpenSnapshot, key: string, cwd?: string): string {
  if (snap.aliases && Object.hasOwn(snap.aliases, key)) return snap.aliases[key]!;
  const { folders } = snap;
  if (!cwd || !folders || neverLookUp(cwd)) return key;
  const alike = Object.keys(folders).filter((k) => k.toLowerCase() === key.toLowerCase());
  if (!alike.some((k) => k !== key)) return key;
  const root = projectRootOf(cwd);
  return alike.sort((a, b) => Number(b === key) - Number(a === key)).find((k) => sameFolder(folders[k]!, root)) ?? key;
}

/**
 * Titles of a manager's open tasks (`by: "managers"`) or a project's (`"projects"`, with the reader's `cwd` also when its folder is
 * spelled another way), documents and notes left out, at most `max`; [] without a snapshot.
 */
export function openTitles(by: "managers" | "projects", key: string, max = OPEN_PER_KEY, cwd?: string): string[] {
  const snap = readOpenSnapshot();
  if (!snap) return [];
  return (snap[by][by === "projects" ? projectIn(snap, key, cwd) : key] ?? []).filter((t) => t.turn !== "material").slice(0, max).map((t) => t.title);
}
