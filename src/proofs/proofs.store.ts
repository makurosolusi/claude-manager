import type { Database } from "bun:sqlite";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import type { Proof } from "./proofs.types.ts";

// The `task_proofs` table (tasks.db) and the folder its files live in. Proofs are never pruned: the chat card and, later,
// the task keep showing them, unlike browser shots and chat attachments.

export const proofsDir = () => join(appDir(), "proofs");

export interface ProofRow {
  taskId: number;
  managerId: string;
  kind: "picture" | "video";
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
}

export type StoredProof = Pick<ProofRow, "beforeFile" | "beforeAt" | "afterFile" | "afterAt" | "posterFile" | "ms"> & { id: number };

/** The newest proof since `after` with the same task, caption and files handed in. */
export function findProof(db: Database, r: Pick<ProofRow, "taskId" | "caption" | "source">, after: number): StoredProof | null {
  return db.query<StoredProof, [number, string, string, number]>(
    `SELECT id, before_file AS beforeFile, before_at AS beforeAt, after_file AS afterFile, after_at AS afterAt, poster_file AS posterFile, ms FROM task_proofs
     WHERE task_id = ? AND caption = ? AND source = ? AND at > ? ORDER BY id DESC LIMIT 1`,
  ).get(r.taskId, r.caption, r.source, after);
}

/** The newest proof shared on any of these tasks, as the chat shows it. */
export function newestProof(db: Database, taskIds: number[]): Proof | null {
  const r = db.query<StoredProof & Pick<ProofRow, "taskId" | "kind" | "caption">, [string]>(
    `SELECT id, task_id AS taskId, kind, caption, before_file AS beforeFile, before_at AS beforeAt, after_file AS afterFile, after_at AS afterAt, poster_file AS posterFile, ms FROM task_proofs
     WHERE task_id IN (SELECT value FROM json_each(?)) ORDER BY at DESC, id DESC LIMIT 1`,
  ).get(JSON.stringify(taskIds));
  if (!r) return null;
  return {
    cmProof: r.id, task: r.taskId, kind: r.kind, caption: r.caption, after: { file: r.afterFile, at: r.afterAt },
    ...(r.beforeFile !== null && r.beforeAt !== null ? { before: { file: r.beforeFile, at: r.beforeAt } } : {}),
    ...(r.posterFile !== null ? { poster: r.posterFile } : {}), ...(r.ms !== null ? { ms: r.ms } : {}),
  };
}

export function addProofsTable(db: Database): void {
  db.run(`CREATE TABLE IF NOT EXISTS task_proofs(
    id INTEGER PRIMARY KEY AUTOINCREMENT, task_id INTEGER NOT NULL,
    manager_id TEXT NOT NULL, kind TEXT NOT NULL,
    caption TEXT NOT NULL, before_file TEXT, before_at INTEGER,
    before_from TEXT,
    after_file TEXT, after_at INTEGER, page TEXT, width INTEGER,
    height INTEGER, bytes INTEGER NOT NULL, at INTEGER NOT NULL,
    source TEXT, poster_file TEXT, ms INTEGER)`);
  db.run("CREATE INDEX IF NOT EXISTS task_proofs_task ON task_proofs(task_id)");
}

export function insertProof(db: Database, r: ProofRow): number {
  const res = db.run(
    `INSERT INTO task_proofs (task_id, manager_id, kind, caption, before_file, before_at, after_file, after_at, width, height, bytes, at, source, poster_file, ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [r.taskId, r.managerId, r.kind, r.caption, r.beforeFile, r.beforeAt, r.afterFile, r.afterAt, r.width, r.height, r.bytes, r.at, r.source, r.posterFile, r.ms],
  );
  return Number(res.lastInsertRowid);
}
