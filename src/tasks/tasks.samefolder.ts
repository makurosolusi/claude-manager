import { Database, type SQLQueryBindings } from "bun:sqlite";
import { chmodSync, existsSync, renameSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { projectKeyOf, projectRootOf } from "../host/pins.ts";
import { neverLookUp } from "../storage/path.real.ts";
import { sameFolder } from "../storage/path.same.ts";
import { holdOf } from "./tasks.decide.ts";
import { addHistory, applyStep, getTask } from "./tasks.store.ts";
import { isOpen, taskRef } from "./tasks.types.ts";

// One folder is one project (docs/plans/nothing-forgotten-t2061.md, package F): a project key is the folder as it was typed, so a
// folder opened with different capitals got two keys. This folds the rows of such a folder onto one key and picks the key of new rows.

/** True when two project roots are one folder (storage/path.same.ts). */
export type SameFolder = (a: string, b: string) => boolean;
export interface MergeOptions {
  same: SameFolder;
  now: number;
  log: (line: string) => void;
  /** Where the copy made before the first merge goes; default next to the database. Null = no place for one, so nothing is merged. */
  copyTo?: string | null;
}

const COPY_NAME = "tasks.db.before-merge";
const BY = "host";
/** Tables with a project key, and the column that holds it. */
const KEYED = [["tasks", "project"], ["task_inbox", "project"], ["owner_questions", "project"], ["central_news", "project_key"]] as const;
/** The board's own of them: a lookup reads no other, so a broken news table fails no task verb. */
const BOARD = KEYED.slice(0, 3);
/** Scopes that hold the project key: its own rows and brain notes, documents, notes' checklist lines. A chat's own list has another scope and keeps it. */
const SCOPES = ["", "doc:", "note:"] as const;

const all = <T>(db: Database, sql: string, ...binds: SQLQueryBindings[]): T[] => db.query<T, SQLQueryBindings[]>(sql).all(...binds);
const marks = (list: readonly unknown[]) => list.map(() => "?").join(",");

const aliasOf = (db: Database, key: string): string | null =>
  db.query<{ key: string }, [string]>("SELECT key FROM project_keys WHERE alias = ?").get(key)?.key ?? null;
/** The keys that have rows, by their lower-case text, as of `stamp`. */
const known = new WeakMap<Database, { stamp: string; keys: Map<string, string[]> }>();
/** The keys with rows that equal `key` but for letter case, `key` itself first when it has some. All keys are read once per change of the database. */
function alikeKeys(db: Database, key: string): string[] {
  const { stamp } = db.query<{ stamp: string }, []>(
    "SELECT total_changes() || ' ' || (SELECT data_version FROM pragma_data_version) || ' ' || (SELECT schema_version FROM pragma_schema_version) AS stamp").get()!;
  let now = known.get(db);
  if (now?.stamp !== stamp) {
    const keys = all<{ key: string }>(db, BOARD.map(([table, col]) => `SELECT ${col} AS key FROM ${table}`).join(" UNION ")).map((r) => r.key);
    known.set(db, (now = { stamp, keys: Map.groupBy(keys, (k) => k.toLowerCase()) }));
  }
  const alike = now.keys.get(key.toLowerCase()) ?? [];
  return alike.includes(key) ? [key, ...alike.filter((k) => k !== key)] : alike;
}

/** The project roots of the rows under `keys`, per key. Only folders the key was really made from: a folder that is gone can answer with one above it. */
function rootsOf(db: Database, keys: readonly string[], managers: readonly { projectKey: string; cwd: string }[] = []): Map<string, Set<string>> {
  const roots = new Map(keys.map((k) => [k, new Set<string>()]));
  const rows = all<{ key: string; cwd: string }>(db, ["tasks", "task_inbox"].map((t) => `SELECT project AS key, cwd FROM ${t} WHERE project IN (${marks(keys)})`).join(" UNION "), ...keys, ...keys);
  for (const { key, cwd } of [...rows, ...managers.map((m) => ({ key: m.projectKey, cwd: m.cwd }))]) {
    if (!roots.has(key) || neverLookUp(cwd)) continue;
    const root = projectRootOf(cwd);
    if (root.replace(/[^a-zA-Z0-9]/g, "-").toLowerCase() === key.toLowerCase()) roots.get(key)!.add(root);
  }
  return roots;
}

/** What the disk said of a folder, per way to compare and database: a chat list is read far too often to ask it each time. */
const proven = new WeakMap<SameFolder, WeakMap<Database, Map<string, string>>>();
function provenIn(same: SameFolder, db: Database): Map<string, string> {
  const perDb = proven.get(same) ?? new WeakMap<Database, Map<string, string>>();
  const seen = perDb.get(db) ?? new Map<string, string>();
  proven.set(same, perDb.set(db, seen));
  return seen;
}

/** The first of the `alike` keys that is the folder `cwd`, else `key`. Kept once the folders were there to compare; a missing one is looked at again. */
function keyOfFolder(db: Database, key: string, alike: readonly string[], cwd: string, same: SameFolder): string {
  const seen = provenIn(same, db);
  const question = JSON.stringify([key, cwd, ...alike]);
  const answer = seen.get(question);
  if (answer !== undefined) return answer;
  const root = projectRootOf(cwd);
  const roots = rootsOf(db, alike);
  const found = alike.find((k) => [...roots.get(k)!].some((r) => same(r, root)));
  const allThere = () => existsSync(cwd) && alike.every((k) => roots.get(k)!.size > 0 && [...roots.get(k)!].every((r) => existsSync(r)));
  if (found !== undefined || allThere()) seen.set(question, found ?? key);
  return found ?? key;
}

/**
 * The key the board has for `key`: a merged key's winner, else the one that differs in letter case only and is proven to stand for
 * the folder `cwd`, unless rows of `key` are of that folder. Two folders may differ in just that (`My App`, `my-app`), and the first
 * typed `my app` has the key of the second, so without a `cwd` or a proof it is `key` itself.
 */
export function canonKey(db: Database, key: string, cwd?: string, same: SameFolder = sameFolder): string {
  const alias = aliasOf(db, key);
  if (alias !== null) return alias;
  if (!cwd || neverLookUp(cwd)) return key;
  const alike = alikeKeys(db, key);
  return alike.some((k) => k !== key) ? keyOfFolder(db, key, alike, cwd, same) : key;
}

/** The project key of a new row made in `cwd`: the key its folder has already, however it is spelled. */
export const projectKeyIn = (db: Database, cwd: string, same: SameFolder): string => canonKey(db, projectKeyOf(cwd), cwd, same);

/**
 * Folds the rows of a folder that has several keys onto one: the key its chats use, else the one with most rows. Documents and
 * notes both halves have keep the winner's row. Before the first merge the database is copied; no copy, no merge. All of it is one
 * transaction, and a failure is logged and leaves everything as it was, so the host still starts. Nothing to do: no write.
 */
export function mergeFolders(db: Database, managers: readonly { projectKey: string; cwd: string }[], o: MergeOptions): { moved: number; doubles: number } {
  const none = { moved: 0, doubles: 0 };
  const merges = findMerges(db, managers, o.same);
  if (!merges.length) return none;
  const copy = o.copyTo === undefined ? (db.filename && db.filename !== ":memory:" ? join(dirname(db.filename), COPY_NAME) : null) : o.copyTo;
  let made: boolean;
  try {
    if (copy === null) throw new Error("no place for a copy");
    made = keepCopy(db, copy);
  } catch (err) {
    o.log(`tasks: folders not merged, the copy of the database failed: ${(err as Error).message}`);
    return none;
  }
  try {
    const n = db.transaction(() => merges.map((m) => mergeOne(db, m.from, m.to, o.now))).immediate();
    n.forEach((r, i) => o.log(`tasks: merged ${merges[i]!.from} into ${merges[i]!.to}: ${r.text}, ${r.doubles} double`));
    return { moved: n.reduce((s, r) => s + r.moved, 0), doubles: n.reduce((s, r) => s + r.doubles, 0) };
  } catch (err) {
    o.log(`tasks: folders not merged, nothing changed: ${(err as Error).message}`);
    if (made) dropCopy(copy!, o.log); // the next try copies the database as it is then
    return none;
  }
}

function dropCopy(path: string, log: (line: string) => void): void {
  try {
    rmSync(path, { force: true });
  } catch (err) {
    log(`tasks: the unused copy ${path} stays: ${(err as Error).message}`);
  }
}

/** Makes the copy at `path`, readable by the owner only; false when a readable one is there already. */
function keepCopy(db: Database, path: string): boolean {
  if (existsSync(path)) {
    const old = new Database(path, { readonly: true });
    try {
      old.query("SELECT COUNT(*) FROM tasks").get();
    } finally {
      old.close();
    }
    return false;
  }
  const tmp = `${path}.tmp`;
  rmSync(tmp, { force: true }); // left by a host that stopped in the middle
  try {
    db.query("VACUUM INTO ?").run(tmp);
    chmodSync(tmp, 0o600); // until here only the folder (0700, tasks.db.ts) keeps others out
    renameSync(tmp, path);
  } finally {
    rmSync(tmp, { force: true });
  }
  return true;
}

/** Which key goes into which: keys that differ in letter case only and stand for one folder. One whose rows or chats are of several folders stays out of it. */
function findMerges(db: Database, managers: readonly { projectKey: string; cwd: string }[], same: SameFolder): { from: string; to: string }[] {
  const keys = new Set([...all<{ key: string }>(db, KEYED.map(([table, col]) => `SELECT ${col} AS key FROM ${table}`).join(" UNION ")).map((r) => r.key), ...managers.map((m) => m.projectKey)]);
  const merges: { from: string; to: string }[] = [];
  for (const alike of Map.groupBy(keys, (k) => k.toLowerCase()).values()) {
    if (alike.length < 2) continue;
    const roots = rootsOf(db, alike, managers);
    const folders: string[][] = [];
    for (const key of alike) {
      const [one, ...others] = [...roots.get(key)!].filter((r) => existsSync(r)); // a folder that is gone is no second one
      if (others.some((r) => !same(r, one!))) continue;
      const folder = folders.find((f) => f.some((k) => [...roots.get(k)!].some((a) => [...roots.get(key)!].some((b) => same(b, a)))));
      if (folder) folder.push(key);
      else folders.push([key]);
    }
    for (const folder of folders) {
      if (folder.length < 2) continue;
      const chats = (k: string) => managers.filter((m) => m.projectKey === k).length;
      const rows = new Map(folder.map((k) => [k, KEYED.reduce((n, [table, col]) => n + all<{ n: number }>(db, `SELECT COUNT(*) AS n FROM ${table} WHERE ${col} = ?`, k)[0]!.n, 0)]));
      const [to, ...rest] = folder.sort((a, b) => chats(b) - chats(a) || rows.get(b)! - rows.get(a)! || (a < b ? -1 : 1));
      // A key only a chat record has: there is nothing to move.
      merges.push(...rest.filter((k) => rows.get(k)! > 0).map((from) => ({ from, to: to! })));
    }
  }
  return merges;
}

function mergeOne(db: Database, from: string, to: string, now: number): { moved: number; doubles: number; text: string } {
  const doubles = foldDoubles(db, from, to, now);
  const counts = KEYED.map(([table, col]) => db.run(`UPDATE ${table} SET ${col} = ? WHERE ${col} = ?`, [to, from]).changes);
  for (const s of SCOPES) db.run("UPDATE tasks SET scope = ? WHERE scope = ?", [s + to, s + from]);
  // Where the winner has read a file its own index row stays: without it the file would count as edited and set the card's status anew.
  db.run("UPDATE OR IGNORE task_docs SET project = ? WHERE project = ?", [to, from]);
  db.run("DELETE FROM task_docs WHERE project = ?", [from]);
  db.run("DELETE FROM task_brain WHERE project IN (?, ?)", [from, to]);
  db.run("DELETE FROM project_keys WHERE alias = ?", [to]);
  db.run("UPDATE project_keys SET key = ? WHERE key = ?", [to, from]);
  db.run("INSERT INTO project_keys (alias, key) VALUES (?, ?) ON CONFLICT(alias) DO UPDATE SET key = excluded.key", [from, to]);
  const [tasks, messages, questions, news] = counts as [number, number, number, number];
  return { moved: tasks + messages + questions + news, doubles, text: `${tasks} tasks, ${messages} messages, ${questions} questions, ${news} news` };
}

/** Rows both halves have: the winner's stays, the loser's gives it all it holds and ends. Returns how many. */
function foldDoubles(db: Database, from: string, to: string, now: number): number {
  const pairs = SCOPES.flatMap((s) => all<{ loser: number; winner: number; source: string }>(db, `SELECT l.id AS loser, w.id AS winner, l.source FROM tasks l
    JOIN tasks w ON w.source = l.source AND w.ext_id = l.ext_id AND w.scope = ? WHERE l.scope = ? AND l.ext_id IS NOT NULL ORDER BY l.id`, s + to, s + from)
    .map((p) => ({ ...p, same: s !== "" || p.source === "brain" })));
  const winners = new Map(pairs.filter((p) => p.same).map((p) => [p.loser, p.winner]));
  for (const { loser, winner, same } of pairs) {
    if (!same) { // work, not a document or note: it stays open as its own row
      db.run("UPDATE tasks SET ext_id = NULL WHERE id = ?", [loser]);
      continue;
    }
    handOver(db, loser, winner, winners);
    const doc = getTask(db, loser)!;
    db.run("UPDATE tasks SET ext_id = NULL, doc = NULL WHERE id = ?", [loser]);
    // The file may name the loser as `(T-n)`: read it once more, as a file nobody edited, so the winner's number is written.
    if (doc.kind === "step" && doc.doc) db.run("UPDATE task_docs SET indexed_at = 0 WHERE project IN (?, ?) AND path = ?", [from, to, doc.doc.split("#")[0]!]);
    if (isOpen(doc.status)) {
      applyStep(db, doc, { status: "cancelled", why: null, result: "merged", history: [
        { kind: "status", field: "status", old: doc.status, new: "cancelled", why: `same document as ${taskRef(winner)}` }] }, BY, now);
    }
  }
  return winners.size;
}

/** `id` and every task above it. */
const lineOf = (db: Database, id: number): Set<number> => new Set(all<{ id: number }>(db, `WITH RECURSIVE up(id) AS (SELECT ? UNION SELECT p.parent_id FROM tasks p JOIN up ON p.id = up.id
  WHERE p.parent_id IS NOT NULL) SELECT id FROM up`, id).map((r) => r.id));

/** Everything that hangs on `loser` hangs on `winner` from here on. History stays with its row. */
function handOver(db: Database, loser: number, winner: number, winners: ReadonlyMap<number, number>): void {
  const [l, w] = [getTask(db, loser)!, getTask(db, winner)!];
  if (lineOf(db, winner).has(loser)) {
    // The winner takes the loser's place, so it does not end up below itself.
    db.run("UPDATE tasks SET parent_id = NULL WHERE id = ?", [winner]);
    const above = l.parentId === null ? null : winners.get(l.parentId) ?? l.parentId;
    if (above !== null && !lineOf(db, above).has(winner) && !lineOf(db, above).has(loser)) db.run("UPDATE tasks SET parent_id = ? WHERE id = ?", [above, winner]);
  }
  for (const { id } of all<{ id: number }>(db, "SELECT id FROM tasks WHERE parent_id = ? AND id <> ?", loser, winner)) {
    if (!winners.has(id)) db.run("UPDATE tasks SET parent_id = ? WHERE id = ?", [winner, id]); // a double below it ends as well
  }
  // An open question of a closed task is withdrawn by the host: his question then stays open without a task.
  if (!isOpen(w.status)) db.run("UPDATE owner_questions SET task_id = NULL WHERE task_id = ? AND state = 'open'", [loser]);
  for (const table of ["task_runs", "task_inbox", "owner_questions", "task_proofs", "task_docs"]) db.run(`UPDATE ${table} SET task_id = ? WHERE task_id = ?`, [winner, loser]);
  db.run(`INSERT OR IGNORE INTO task_links (task_id, waits_for, at) SELECT a, b, at FROM (SELECT CASE task_id WHEN ?1 THEN ?2 ELSE task_id END AS a,
    CASE waits_for WHEN ?1 THEN ?2 ELSE waits_for END AS b, at FROM task_links WHERE task_id = ?1 OR waits_for = ?1) WHERE a <> b`, [loser, winner]);
  db.run("DELETE FROM task_links WHERE task_id = ?1 OR waits_for = ?1", [loser]);
  db.run(`UPDATE task_wishes SET task_id = ?2, n = n + (SELECT COALESCE(MAX(n), 0) FROM task_wishes WHERE task_id = ?2)
    WHERE task_id = ?1 AND text NOT IN (SELECT text FROM task_wishes WHERE task_id = ?2)`, [loser, winner]);
  const key = [`task:${winner}`, `task:${loser}`];
  db.run("UPDATE needs_asks SET key = ? WHERE key = ?", key);
  db.run("UPDATE OR IGNORE needs_snooze SET key = ? WHERE key = ?", key);
  const hold = holdOf(db, loser);
  if (!hold || w.status !== "backlog" || holdOf(db, winner)) return;
  db.run("DELETE FROM task_holds WHERE task_id = ?", [winner]); // one that no longer counts
  db.run("UPDATE task_holds SET task_id = ? WHERE task_id = ?", [winner, loser]);
  // A hold counts only with the decision row that made it (tasks.held.ts).
  addHistory(db, winner, { kind: "field", field: "decision", new: hold.until === null ? "keep" : "later", why: hold.why,
    ref: JSON.stringify({ from: hold.from_status, to: "backlog", was: w.why, unverified: w.unverified, hold: null, ...(hold.until === null ? {} : { until: hold.until }) }) }, hold.by, hold.at);
}
