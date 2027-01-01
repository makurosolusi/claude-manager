import type { Database } from "bun:sqlite";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { isTracks, type Proof, type ProofList, type ProofTrack } from "./proofs.types.ts";

// The `task_proofs` table (tasks.db) and the folder its files live in. Proofs are never pruned: the chat card and the
// task's details keep showing them, unlike browser shots and chat attachments.

export const proofsDir = () => join(appDir(), "proofs");

export interface ProofRow {
  taskId: number;
  managerId: string;
  kind: Proof["kind"];
  caption: string;
  beforeFile: string | null;
  beforeAt: number | null;
  afterFile: string;
  afterAt: number;
  width: number | null;
  height: number | null;
  /** Both files together. */
  bytes: number;
  at: number;
  /** Hashes of the files as they were handed in, to know a retry. */
  source: string;
  /** A video's still picture and length. */
  posterFile: string | null;
  ms: number | null;
  /** How `before` was found; null when the manager gave it or there is none. */
  beforeFrom?: "shot" | "owner" | null;
  /** 1 when `after` is cropped to a part of the screen. */
  part?: number | null;
  /** An audio proof's tracks as JSON. */
  tracks?: string | null;
}

export type StoredProof = Pick<ProofRow, "beforeFile" | "beforeAt" | "afterFile" | "afterAt" | "posterFile" | "ms" | "beforeFrom" | "part" | "width" | "height" | "tracks"> & { id: number };

/** The newest proof since `after` with the same task, caption and files handed in. */
export function findProof(db: Database, r: Pick<ProofRow, "taskId" | "caption" | "source">, after: number): StoredProof | null {
  return db.query<StoredProof, [number, string, string, number]>(
    `SELECT id, before_file AS beforeFile, before_at AS beforeAt, after_file AS afterFile, after_at AS afterAt, poster_file AS posterFile, ms, before_from AS beforeFrom, part, width, height, tracks FROM task_proofs
     WHERE task_id = ? AND caption = ? AND source = ? AND at > ? ORDER BY id DESC LIMIT 1`,
  ).get(r.taskId, r.caption, r.source, after);
}

type SharedRow = StoredProof & Pick<ProofRow, "taskId" | "kind" | "caption" | "at">;

const SHARED = `SELECT id, task_id AS taskId, kind, caption, before_file AS beforeFile, before_at AS beforeAt, after_file AS afterFile, after_at AS afterAt, poster_file AS posterFile, ms, before_from AS beforeFrom, part, width, height, tracks, at FROM task_proofs
     WHERE task_id IN (SELECT value FROM json_each(?)) ORDER BY at DESC, id DESC LIMIT ?`;

/** The stored tracks, or undefined when the column is empty or damaged. */
export function tracksOf(json: string | null | undefined): ProofTrack[] | undefined {
  if (!json) return undefined;
  try {
    const v: unknown = JSON.parse(json);
    return isTracks(v) ? v : undefined;
  } catch {
    return undefined; // a damaged row loses its sounds, never the whole list of proofs
  }
}

const proofOf = (r: SharedRow): Proof => ({
  cmProof: r.id, task: r.taskId, kind: r.kind, caption: r.caption, after: { file: r.afterFile, at: r.afterAt },
  ...(r.beforeFile !== null && r.beforeAt !== null ? { before: { file: r.beforeFile, at: r.beforeAt } } : {}),
  ...(r.posterFile !== null ? { poster: r.posterFile } : {}), ...(r.ms !== null ? { ms: r.ms } : {}),
  ...(r.beforeFrom === "owner" ? { beforeFrom: r.beforeFrom } : {}), ...(r.part ? { part: true as const } : {}),
  ...(r.width && r.height ? { width: r.width, height: r.height } : {}),
  ...(r.kind === "audio" && tracksOf(r.tracks) ? { tracks: tracksOf(r.tracks) } : {}),
});

/** The newest proof shared on any of these tasks, as the chat shows it. */
export function newestProof(db: Database, taskIds: number[]): Proof | null {
  const r = db.query<SharedRow, [string, number]>(SHARED).get(JSON.stringify(taskIds), 1);
  return r ? proofOf(r) : null;
}

/** The newest `limit` proofs shared on any of these tasks, and how many there are in all. */
export function proofsOf(db: Database, taskIds: number[], limit: number): ProofList {
  const ids = JSON.stringify(taskIds);
  const items = db.query<SharedRow, [string, number]>(SHARED).all(ids, limit).map((r) => ({ ...proofOf(r), at: r.at }));
  const total = db.query<{ n: number }, [string]>("SELECT COUNT(*) AS n FROM task_proofs WHERE task_id IN (SELECT value FROM json_each(?))").get(ids)!.n;
  return { items, total };
}

/** Proofs one detail carries; a page or a phone never needs a longer history at once. */
export const DETAIL_PROOFS_MAX = 20;

/**
 * What a task's or request's details carry. `family` is the task itself first, then its steps, whose title says which step a
 * proof is of. A failed read is logged and left out: the pictures must never take the details down with them.
 */
export function detailProofs(db: Database, family: readonly { id: number; title: string }[], log: (line: string) => void = console.warn): { proofs?: ProofList } {
  const [own, ...steps] = family;
  try {
    const titles = new Map(steps.map((s) => [s.id, s.title]));
    const { items, total } = proofsOf(db, family.map((t) => t.id), DETAIL_PROOFS_MAX);
    return { proofs: { items: items.map((p) => (titles.has(p.task) ? { ...p, step: titles.get(p.task)! } : p)), total } };
  } catch (err) {
    log(`proofs: reading those of T-${own?.id} failed, its details go without them: ${(err as Error).message}`);
    return {};
  }
}

export function addProofsTable(db: Database): void {
  db.run(`CREATE TABLE IF NOT EXISTS task_proofs(
    id INTEGER PRIMARY KEY AUTOINCREMENT, task_id INTEGER NOT NULL,
    manager_id TEXT NOT NULL, kind TEXT NOT NULL,
    caption TEXT NOT NULL, before_file TEXT, before_at INTEGER,
    before_from TEXT,
    after_file TEXT, after_at INTEGER, page TEXT, width INTEGER,
    height INTEGER, bytes INTEGER NOT NULL, at INTEGER NOT NULL,
    source TEXT, poster_file TEXT, ms INTEGER, part INTEGER, tracks TEXT)`);
  db.run("CREATE INDEX IF NOT EXISTS task_proofs_task ON task_proofs(task_id)");
  const cols = db.query<{ name: string }, []>("PRAGMA table_info(task_proofs)").all();
  if (!cols.some((c) => c.name === "part")) db.run("ALTER TABLE task_proofs ADD COLUMN part INTEGER");
  if (!cols.some((c) => c.name === "tracks")) db.run("ALTER TABLE task_proofs ADD COLUMN tracks TEXT");
}

export function insertProof(db: Database, r: ProofRow): number {
  const res = db.run(
    `INSERT INTO task_proofs (task_id, manager_id, kind, caption, before_file, before_at, after_file, after_at, width, height, bytes, at, source, poster_file, ms, before_from, part, tracks)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [r.taskId, r.managerId, r.kind, r.caption, r.beforeFile, r.beforeAt, r.afterFile, r.afterAt, r.width, r.height, r.bytes, r.at, r.source, r.posterFile, r.ms, r.beforeFrom ?? null, r.part ?? null, r.tracks ?? null],
  );
  return Number(res.lastInsertRowid);
}
