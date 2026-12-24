import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { tasksDir } from "../tasks/tasks.db.ts";
import { cutText, holdsKey, looksPrivate } from "./memory.docs.ts";
import type { Piece } from "./memory.types.ts";

// The tasks of a project, from the tasks store, only read.

const BUSY_MS = 50;

export interface TaskRow {
  id: number;
  cwd: string;
  title: string;
  body: string;
  result: string | null;
  status: string;
  updated_at: number;
}

export const tasksPath = (): string => join(tasksDir(), "tasks.db");

/** Null when there is no tasks store yet. */
export function openTaskReader(path = tasksPath()): Database | null {
  if (!existsSync(path)) return null;
  const db = new Database(path, { readwrite: true }); // a WAL database can't always be read through a read-only handle
  db.run(`PRAGMA busy_timeout = ${BUSY_MS}`);
  db.run("PRAGMA query_only = ON");
  return db;
}

/** The project keys the tasks store knows. */
export const taskProjects = (db: Database): string[] => db.query<{ project: string }, []>("SELECT DISTINCT project FROM tasks").all().map((r) => r.project);

/** Up to `limit` tasks of one stored project key with an id above `after`, by id. */
export function tasksAfter(db: Database, project: string, after: number, limit: number): TaskRow[] {
  // `result` is added by newer versions on open: a store no newer version has opened lacks it.
  const result = db.query<{ name: string }, []>("PRAGMA table_info(tasks)").all().some((c) => c.name === "result") ? "result" : "NULL AS result";
  return db.query<TaskRow, [string, number, number]>(
    `SELECT id, cwd, title, body, ${result}, status, updated_at FROM tasks WHERE project = ? AND id > ? ORDER BY id LIMIT ?`,
  ).all(project, after, limit);
}

export const taskRef = (row: TaskRow): string => `T-${row.id}`;

export const taskHash = (row: TaskRow): string => Bun.hash(JSON.stringify([row.title, row.body, row.result, row.status, row.updated_at, row.cwd])).toString(16);

/** A task as searchable pieces: its body and what it came to; a piece that looks secret is left out. */
export function taskPieces(row: TaskRow): Piece[] {
  const text = [row.body, row.result].filter(Boolean).join("\n\n");
  const hash = taskHash(row);
  if (holdsKey(text)) return [];
  const parts = cutText(text);
  return (parts.length ? parts : [""]) // a task with only a title is still found by it
    .filter((part) => !looksPrivate(`${row.title}\n${part}`))
    .map((part) => ({ title: row.title, text: part, at: row.updated_at, cwd: row.cwd, state: row.status, hash }));
}
