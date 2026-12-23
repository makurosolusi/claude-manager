import { rmSync } from "node:fs";
import { CliError } from "../cli.error.ts";
import { confine } from "../server/workspace.path.ts";
import { entryOf, type LedgerRow } from "./shadow.ledger.ts";
import { nestedRepoOf } from "./shadow.nested.ts";
import type { Project } from "./shadow.project.ts";
import type { UndoResult } from "./shadow.types.ts";

export interface UndoArgs { entryId: string; path?: string; force?: boolean; by: string }

/** The row Undo (or a diff) works on: 404 when unknown, 409 `open` while it runs, 409 `untracked` when no snapshots exist. */
export function closedRow(p: Project, id: string, verb: "diff" | "undo"): LedgerRow {
  const row = p.rows().find((r) => r.id === id);
  if (!row) throw new CliError(`changes: no entry ${id}`, 1, "not_found");
  if (row.state === "open") throw new CliError("changes: this entry is still open", 1, "conflict", "open");
  if (row.state === "untracked" || !row.before || !row.after) {
    if (verb === "undo") throw new CliError("changes: this entry was not tracked, so it cannot be undone", 1, "conflict", "untracked");
    throw new CliError(`changes: no file ${id} in an untracked entry`, 1, "not_found");
  }
  return row;
}

/**
 * Puts the entry's files (or one `path`) back as they were before it. A file changed since the entry ended (and not already back as it was) is a conflict:
 * without `force` nothing is written (`entry: null`). Added files are deleted, the rest restored from the before-snapshot.
 * Every path goes through `confine()` first, so nothing is written through a symlink, and none may lie in another git
 * checkout (`nestedRepoOf`): that is work this entry does not own. One path that fails refuses the whole undo.
 */
export async function undoEntry(p: Project, a: UndoArgs): Promise<UndoResult> {
  const row = closedRow(p, a.entryId, "undo");
  const files = a.path === undefined ? row.files : row.files.filter((f) => f.path === a.path);
  if (!files.length) throw new CliError(a.path === undefined ? `changes: entry ${a.entryId} has no files to undo` : `changes: entry ${a.entryId} has no file ${a.path}`, 1, "not_found");
  const targets = files.map((f) => ({ f, abs: confine(p.shadow.root, f.path, true) }));
  const nested = await nestedRepoOf(p.shadow.root, files.map((f) => f.path));
  if (nested) throw new CliError(`changes: ${nested} is its own git project now, so nothing in it is undone`, 1, "conflict", "nested-repo");
  const now = await p.shadow.snap();
  const since = new Set(await p.shadow.names(row.after!, now));
  const notRestored = new Set(await p.shadow.names(row.before!, now)); // a file already back to its old content (undone alone earlier) is no conflict
  const conflicts = files.map((f) => f.path).filter((x) => since.has(x) && notRestored.has(x));
  if (conflicts.length && !a.force) return { undone: [], conflicts, entry: null };

  const begun = await p.begin({ id: crypto.randomUUID(), kind: "undo", managerId: row.managerId, turnId: row.turnId, undoOf: row.id, by: a.by, label: "Undo" });
  p.open(begun);
  let failure: Error | null = null;
  try {
    for (const t of targets) if (t.f.status === "added") rmSync(t.abs, { force: true });
    const restore = targets.filter((t) => t.f.status !== "added").map((t) => t.f.path);
    if (restore.length) await p.shadow.restore(row.before!, restore);
  } catch (err) {
    failure = err as Error;
  }
  const entry = await p.finish(begun); // closed even after a failed write, so what did change is still undoable
  if (failure) throw new Error(`undo of ${row.id} failed part way: ${failure.message}`, { cause: failure });
  const changed = new Set(entry.files.map((f) => f.path)); // a file already back to its old content is not counted
  return { undone: files.map((f) => f.path).filter((x) => changed.has(x)), conflicts: [], entry };
}
