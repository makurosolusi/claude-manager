import { Database } from "bun:sqlite";
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBrain, writeBrain } from "../src/brain/brain.store.ts";
import { emptyBrain } from "../src/brain/brain.types.ts";
import { projectKeyOf } from "../src/host/pins.ts";
import { orphanQuestions } from "../src/tasks/questions.store.ts";
import { syncBrain } from "../src/tasks/tasks.brain.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { holdOf } from "../src/tasks/tasks.decide.ts";
import { indexDocs } from "../src/tasks/tasks.docs.ts";
import { canonKey, mergeFolders, projectKeyIn } from "../src/tasks/tasks.samefolder.ts";
import { addHistory, getTask, listHistory, listTasks, type NewTask, upsertTask } from "../src/tasks/tasks.store.ts";
import type { SyncCtx } from "../src/tasks/tasks.sync.ts";
import { MID } from "./tasks.fixture.ts";

const dirs: string[] = [];
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

const PLAN = "docs/plans/a.md";
const NOW = 5000;
const fold = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** A real folder `proj` (the winner W) and the same path spelled `PROJ` (the loser L); W is the key its chat uses. */
function setup() {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "tasks-same-")));
  dirs.push(top);
  const [cwd, other] = [join(top, "proj"), join(top, "PROJ")];
  mkdirSync(join(cwd, "docs/plans"), { recursive: true });
  const db = openTasksDb(join(top, "state", "tasks.db"));
  const key = (p: string) => p.replace(/[^a-zA-Z0-9]/g, "-");
  const [W, L] = [key(cwd), key(other)];
  const lines: string[] = [];
  const add = (half: "W" | "L", o: Partial<NewTask> = {}) => upsertTask(db, { project: half === "W" ? W : L, cwd: half === "W" ? cwd : other, title: "x", source: "auto", ...o }, "host", 100).task.id;
  const doc = (half: "W" | "L", ext = PLAN, o: Partial<NewTask> = {}) => add(half, { scope: `doc:${half === "W" ? W : L}`, extId: ext, doc: ext, kind: ext.includes("#") ? "step" : "plan", status: "backlog", ...o });
  const merge = (o: Partial<Parameters<typeof mergeFolders>[2]> = {}) => mergeFolders(db, [{ projectKey: W, cwd }], { same: fold, now: NOW, log: (l) => void lines.push(l), ...o });
  const run = (sql: string, ...b: (string | number | null)[]) => void db.run(sql, b);
  const inbox = (project: string, taskId: number | null, uuid: string) => run("INSERT INTO task_inbox (manager_id, project, cwd, channel, msg_uuid, text, at, state, task_id) VALUES (?,?,?,'dashboard',?,'please do it',1,'open',?)", MID, project, other, uuid, taskId);
  const ask = (project: string, taskId: number | null) => run("INSERT INTO owner_questions (manager_id, project, task_id, text, asked_at) VALUES (?,?,?,'which one?',1)", MID, project, taskId);
  const news = (project: string) => run("INSERT INTO central_news (at, project_key, project, manager_id, kind, text, state) VALUES (1,?,'proj',?,'done','built','waiting')", project, MID);
  return { top, cwd, other, db, W, L, lines, add, doc, merge, run, inbox, ask, news, copy: join(top, "state", "tasks.db.before-merge") };
}
/** The folders `My App` (with a row) and `my-app`, and the first one typed `my app`, which has the key of the second; `put` adds a row. */
function twoApps() {
  const s = setup();
  const [first, second, typed] = [join(s.top, "My App"), join(s.top, "my-app"), join(s.top, "my app")];
  for (const dir of [first, second, typed]) mkdirSync(dir, { recursive: true }); // on a disk that tells case apart `typed` has to be there too
  const put = (keyOf: string, cwd: string) => upsertTask(s.db, { project: projectKeyOf(keyOf), cwd, title: "x", source: "manager" }, "host", 1).task.id;
  put(first, first);
  return { ...s, first, second, typed, put };
}
type S = ReturnType<typeof setup>;
/** Every row of every table, to see that nothing at all changed. */
const dump = (db: Database) => Object.fromEntries(db.query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map(({ name }) => [name, db.query(`SELECT * FROM "${name}"`).all()]));
const rows = <T>(db: Database, sql: string) => db.query<T, []>(sql).all();

/** Both halves with documents, brain notes, a plain task, a request, a message, a question and a piece of news. */
function halves(s: S) {
  const w = s.doc("W");
  const l = s.doc("L");
  s.doc("W", "docs/plans/closed.md", { status: "done" });
  const lateOpen = s.doc("L", "docs/plans/closed.md");
  const bothClosed = [s.doc("W", "docs/plans/old.md", { status: "done" }), s.doc("L", "docs/plans/old.md", { status: "done" })];
  const only = s.doc("L", "docs/plans/only.md");
  const [wb, lb] = [s.add("W", { source: "brain", extId: "b1", status: "backlog" }), s.add("L", { source: "brain", extId: "b1", status: "backlog" })];
  const plain = s.add("L", { source: "manager", title: "plain" });
  const request = s.add("L", { source: "owner", kind: "request", extId: "req:7", title: "his words", body: "all his words" });
  s.inbox(s.L, null, "u1");
  s.ask(s.L, null);
  s.news(s.L);
  return { w, l, lateOpen, bothClosed, only, wb, lb, plain, request };
}

describe("mergeFolders", () => {
  test("two halves become one project: every row stays, nothing twice, open doubles end with the reason", () => {
    const s = setup();
    const t = halves(s);
    const ids = rows(s.db, "SELECT id, cwd FROM tasks ORDER BY id");
    const before = getTask(s.db, t.request)!;
    expect(s.merge()).toEqual({ moved: 10, doubles: 4 });
    expect(rows(s.db, "SELECT id, cwd FROM tasks ORDER BY id")).toEqual(ids);
    for (const [table, col] of [["tasks", "project"], ["task_inbox", "project"], ["owner_questions", "project"], ["central_news", "project_key"]]) {
      expect(rows(s.db, `SELECT DISTINCT ${col} AS k FROM ${table}`)).toEqual([{ k: s.W }]);
    }
    expect(rows(s.db, "SELECT DISTINCT scope FROM tasks ORDER BY scope")).toEqual([{ scope: s.W }, { scope: `doc:${s.W}` }]);
    expect(rows(s.db, "SELECT 1 FROM tasks WHERE ext_id IS NOT NULL GROUP BY source, scope, ext_id HAVING COUNT(*) > 1")).toEqual([]);
    for (const [loser, winner] of [[t.l, t.w], [t.lb, t.wb], [t.lateOpen, t.lateOpen - 1]] as const) {
      expect(getTask(s.db, loser)).toMatchObject({ status: "cancelled", result: "merged", extId: null, doc: null });
      expect(listHistory(s.db, loser).items[0]).toMatchObject({ kind: "status", new: "cancelled", why: `same document as T-${winner}`, by: "host" });
    }
    expect(getTask(s.db, t.w)!.status).toBe("backlog");
    expect(getTask(s.db, t.lateOpen - 1)!.status).toBe("done");
    // Both closed: no new move. Plain rows: no history row, and they keep their time.
    expect(getTask(s.db, t.bothClosed[1]!)).toMatchObject({ status: "done", extId: null, updatedAt: 100 });
    expect(getTask(s.db, t.only)).toMatchObject({ status: "backlog", extId: "docs/plans/only.md", updatedAt: 100 });
    expect(listHistory(s.db, t.plain).items).toHaveLength(1);
    expect(getTask(s.db, t.request)).toEqual({ ...before, project: s.W, scope: s.W });
    expect(rows(s.db, "SELECT text, state FROM task_inbox")).toEqual([{ text: "please do it", state: "open" }]);
    expect(rows(s.db, "SELECT text, state FROM owner_questions")).toEqual([{ text: "which one?", state: "open" }]);
    expect(s.lines).toEqual([`tasks: merged ${s.L} into ${s.W}: 7 tasks, 1 messages, 1 questions, 1 news, 4 double`]);
    // The old key still finds the project.
    expect(canonKey(s.db, s.L)).toBe(s.W);
    expect(listTasks(s.db, { project: canonKey(s.db, s.L) }).items.length).toBeGreaterThan(0);
  });

  test("the copy holds the state before, for the owner only", () => {
    const s = setup();
    halves(s);
    s.merge();
    expect(statSync(s.copy).mode & 0o777).toBe(0o600);
    const old = new Database(s.copy, { readonly: true });
    expect(old.query("SELECT COUNT(*) AS n FROM tasks WHERE project = ?").get(s.L)).toEqual({ n: 7 });
    old.close();
    expect(existsSync(`${s.copy}.tmp`)).toBe(false);
  });

  test("what hangs on a losing double goes to the winner's row", () => {
    const s = setup();
    const [w, l] = [s.doc("W"), s.doc("L")];
    const peer = s.add("W", { source: "manager" });
    const child = s.add("L", { source: "manager", parentId: l });
    s.run("INSERT INTO task_runs (manager_id, run_key, task_id, role, wstatus, link, started_at) VALUES (?, 'r1', ?, 'coder', 'running', 'explicit', 1)", MID, l);
    s.ask(s.L, l);
    s.inbox(s.L, l, "u1");
    s.run("INSERT INTO task_links (task_id, waits_for, at) VALUES (?,?,1), (?,?,1), (?,?,1)", l, peer, peer, l, l, w);
    s.run("INSERT INTO task_wishes (task_id, n, text) VALUES (?,1,'a'), (?,2,'b'), (?,1,'b'), (?,2,'c'), (?,3,'d')", w, w, l, l, l);
    s.run("INSERT INTO task_holds (task_id, until, from_status, by, why, at) VALUES (?, 9000, 'todo', 'owner:loopback', 'after the release', 50)", l);
    addHistory(s.db, l, { kind: "field", field: "decision", new: "later", ref: "{}" }, "owner:loopback", 50);
    s.run("INSERT INTO needs_snooze (key, until, by) VALUES (?, 1, 'owner')", `task:${l}`);
    s.run("INSERT INTO needs_asks (key, manager_id, text, at, state, uuid) VALUES (?, ?, 'why?', 1, 'sent', 'n1')", `task:${l}`, MID);
    expect(s.merge().doubles).toBe(1);
    expect(getTask(s.db, child)).toMatchObject({ parentId: w, status: "todo" });
    for (const table of ["task_runs", "owner_questions", "task_inbox"]) expect(rows(s.db, `SELECT task_id AS id FROM ${table}`)).toEqual([{ id: w }]);
    expect(rows(s.db, "SELECT task_id AS a, waits_for AS b FROM task_links ORDER BY a")).toEqual([{ a: w, b: peer }, { a: peer, b: w }]);
    expect(s.db.query("SELECT n, text FROM task_wishes WHERE task_id = ? ORDER BY n").all(w)).toEqual([{ n: 1, text: "a" }, { n: 2, text: "b" }, { n: 4, text: "c" }, { n: 5, text: "d" }]);
    expect(holdOf(s.db, w)).toMatchObject({ until: 9000, by: "owner:loopback", why: "after the release" });
    expect(rows(s.db, "SELECT key FROM needs_snooze UNION ALL SELECT key FROM needs_asks")).toEqual([{ key: `task:${w}` }, { key: `task:${w}` }]);
    expect(orphanQuestions(s.db, new Set([MID]))).toEqual([]);
  });

  test("an open question on a double of a closed document stays open", () => {
    const s = setup();
    s.doc("W", PLAN, { status: "done" });
    s.ask(s.L, s.doc("L"));
    s.merge();
    expect(rows(s.db, "SELECT state, task_id AS id FROM owner_questions")).toEqual([{ state: "open", id: null }]);
    expect(orphanQuestions(s.db, new Set([MID]))).toEqual([]);
  });

  test("a winner below its own double takes its place: no loop", () => {
    const s = setup();
    const top = s.add("L", { source: "manager" });
    const l = s.doc("L", PLAN, { parentId: top });
    const middle = s.add("L", { source: "manager", parentId: l });
    const w = s.doc("W", PLAN, { parentId: middle });
    s.merge();
    expect([w, middle, l].map((id) => getTask(s.db, id)!.parentId)).toEqual([top, w, top]);
    // Directly below it, with nothing above.
    const s2 = setup();
    const l2 = s2.doc("L");
    const w2 = s2.doc("W", PLAN, { parentId: l2 });
    s2.merge();
    expect(getTask(s2.db, w2)!.parentId).toBeNull();
  });

  test("two requests with one mark both stay open, with their words", () => {
    const s = setup();
    const ids = (["W", "L"] as const).map((h) => s.add(h, { source: "owner", kind: "request", extId: "req:1", title: `from ${h}` }));
    expect(s.merge()).toEqual({ moved: 1, doubles: 0 });
    expect(ids.map((id) => getTask(s.db, id))).toMatchObject([{ title: "from W", status: "todo", project: s.W }, { title: "from L", status: "todo", project: s.W }]);
  });

  test("a second run writes nothing", () => {
    const s = setup();
    halves(s);
    s.merge();
    const [was, copied] = [dump(s.db), statSync(s.copy).mtimeMs];
    const changes = s.db.query("SELECT total_changes() AS n").get();
    expect(s.merge()).toEqual({ moved: 0, doubles: 0 });
    expect(s.db.query("SELECT total_changes() AS n").get()).toEqual(changes!);
    expect(dump(s.db)).toEqual(was);
    expect(statSync(s.copy).mtimeMs).toBe(copied);
    expect(s.lines).toHaveLength(1);
  });

  test("other folders and a folder that is gone stay as they are, twice in a row", () => {
    const s = setup();
    halves(s);
    const was = dump(s.db);
    for (let i = 0; i < 2; i++) expect(s.merge({ same: () => false })).toEqual({ moved: 0, doubles: 0 });
    expect(dump(s.db)).toEqual(was);
    // A gone folder below a repository answers with the repository, which is not the folder the key names.
    const g = setup();
    mkdirSync(join(g.top, ".git"));
    g.add("W");
    g.add("L");
    const wasG = dump(g.db);
    for (let i = 0; i < 2; i++) expect(g.merge({ same: () => true })).toEqual({ moved: 0, doubles: 0 });
    expect(dump(g.db)).toEqual(wasG);
    expect([s, g].map((x) => existsSync(x.copy))).toEqual([false, false]);
  });

  test.each(["a row", "a chat"])("a key that stands for two folders by %s takes part in no merge, twice in a row", (by) => {
    const s = twoApps();
    s.put(s.second, s.second);
    const typed = { projectKey: projectKeyOf(s.second), cwd: s.typed };
    if (by === "a row") s.put(s.second, s.typed);
    const was = dump(s.db);
    const chats = by === "a chat" ? [typed] : [];
    for (let i = 0; i < 2; i++) expect(mergeFolders(s.db, chats, { same: fold, now: NOW, log: (l) => void s.lines.push(l) })).toEqual({ moved: 0, doubles: 0 });
    expect(dump(s.db)).toEqual(was);
    expect(s.lines).toEqual([]);
  });

  test("rows of a folder that is gone are no second folder: the key is merged as before", () => {
    const s = setup();
    const [real, gone] = [join(s.top, "my-app"), join(s.top, "my app")];
    mkdirSync(real);
    const put = (key: string, cwd: string) => upsertTask(s.db, { project: projectKeyOf(key), cwd, title: "x", source: "auto" }, "host", 1);
    put(real, real);
    put(real, gone);
    put(join(s.top, "MY-APP"), real);
    expect(s.merge().moved).toBe(1);
    expect(rows(s.db, "SELECT DISTINCT project AS k FROM tasks")).toEqual([{ k: projectKeyOf(real) }]);
  });

  test("no copy, no merge: one line, and a later run merges", () => {
    const s = setup();
    halves(s);
    const was = dump(s.db);
    expect(s.merge({ copyTo: join(s.top, "missing", "copy") })).toEqual({ moved: 0, doubles: 0 });
    expect(s.merge({ copyTo: null })).toEqual({ moved: 0, doubles: 0 });
    expect(dump(s.db)).toEqual(was);
    expect(s.lines).toHaveLength(2);
    expect(s.lines.every((l) => l.includes("the copy of the database failed"))).toBe(true);
    // A broken copy is not overwritten and does not count as one.
    writeFileSync(s.copy, "not a database at all");
    expect(s.merge().moved).toBe(0);
    expect(readFileSync(s.copy, "utf8")).toBe("not a database at all");
    rmSync(s.copy);
    expect(s.merge().moved).toBe(10);
  });

  test("an error in the middle leaves everything as it was, and the next run merges", () => {
    const s = setup();
    halves(s);
    s.run("CREATE TRIGGER boom BEFORE UPDATE ON central_news BEGIN SELECT RAISE(ABORT, 'boom'); END");
    const was = dump(s.db);
    expect(s.merge()).toEqual({ moved: 0, doubles: 0 });
    expect(dump(s.db)).toEqual(was);
    expect(s.lines).toEqual(["tasks: folders not merged, nothing changed: boom"]);
    expect(existsSync(s.copy)).toBe(false);
    s.run("DROP TRIGGER boom");
    expect(s.merge()).toEqual({ moved: 10, doubles: 4 });
  });

  test("the next pass over documents and brain makes no double, reopens and closes nothing; a step's number follows the winner", async () => {
    const s = setup();
    const file = join(s.cwd, PLAN);
    writeFileSync(file, "---\nkind: plan\nstatus: active\n---\n# A\n\n## Steps\n- [ ] One\n- [ ] Two\n");
    indexDocs(s.db, s.W, s.cwd, 1000);
    const steps = rows<{ id: number }>(s.db, "SELECT id FROM tasks WHERE kind = 'step' ORDER BY id").map((r) => r.id);
    // The board finished the plan while its header still says active: a pass must not set that back.
    s.run("UPDATE tasks SET status = 'done', done_at = 900 WHERE kind = 'plan'");
    const [lp, ls] = [s.doc("L"), s.doc("L", `${PLAN}#one`)];
    s.run("INSERT INTO task_docs (project, path, mtime_ms, size_bytes, indexed_at, task_id) VALUES (?,?,1,1,1,?)", s.L, PLAN, lp);
    writeFileSync(file, readFileSync(file, "utf8").replace(`(T-${steps[0]})`, `(T-${ls})`));
    const st = statSync(file);
    s.run("UPDATE task_docs SET mtime_ms = ?, size_bytes = ?, hash = NULL WHERE project = ?", Math.floor(st.mtimeMs), st.size, s.W);
    const [wb, lb] = [s.add("W", { source: "brain", extId: "b1", title: "Keep it", status: "backlog" }), s.add("L", { source: "brain", extId: "b1", title: "Keep it", status: "backlog" })];
    const b = emptyBrain();
    b.sections.tasks = [{ id: "b1", text: "Keep it", src: "owner", at: "2026-12-18T10:00:00.000Z", session: "s1" }];
    writeBrain(s.W, b, readBrain(s.W).etag);
    expect(s.merge().doubles).toBe(3);
    const state = () => rows(s.db, "SELECT id, status FROM tasks ORDER BY id");
    const was = state();
    indexDocs(s.db, s.W, s.cwd, NOW + 1);
    await syncBrain({ db: s.db, now: () => NOW + 1 } as SyncCtx, s.W, s.cwd);
    expect(state()).toEqual(was);
    expect(readFileSync(file, "utf8")).toContain(`- [ ] One (T-${steps[0]})`);
    expect(getTask(s.db, wb)!.status).toBe("backlog");
    expect([lb, lp, ls].map((id) => getTask(s.db, id)!.status)).toEqual(["cancelled", "cancelled", "cancelled"]);
    expect(indexDocs(s.db, s.W, s.cwd, NOW + 2)).toBeLessThanOrEqual(1);
    expect(state()).toEqual(was);
  });

  test("a chat's own list keeps its scope; a note's checklist line does not", () => {
    const s = setup();
    const own = s.add("L", { source: "manager", scope: `${MID}:3`, extId: "1" });
    const line = s.add("L", { source: "owner", scope: `note:${s.L}`, extId: "note:n#k", kind: "item" });
    s.merge();
    expect(getTask(s.db, own)).toMatchObject({ project: s.W, scope: `${MID}:3`, extId: "1" });
    expect(getTask(s.db, line)).toMatchObject({ project: s.W, scope: `note:${s.W}`, extId: "note:n#k" });
  });

  test("without a chat the key with most rows wins; three spellings end as one", () => {
    const s = setup();
    const third = s.L.toLowerCase() === s.W ? `${s.W.slice(0, -4)}Proj` : s.L.toLowerCase();
    s.add("W");
    s.add("L");
    s.add("L");
    upsertTask(s.db, { project: third, cwd: join(s.top, "Proj"), title: "x", source: "auto" }, "host", 1);
    mergeFolders(s.db, [], { same: fold, now: NOW, log: () => undefined });
    expect(rows(s.db, "SELECT DISTINCT project AS k FROM tasks")).toEqual([{ k: s.L }]);
    // The next start has a chat on W: the older aliases follow to the new winner.
    s.add("W");
    expect(s.merge().moved).toBe(4);
    expect([s.L, third, s.W].map((k) => canonKey(s.db, k))).toEqual([s.W, s.W, s.W]);
  });

  test("an empty database and 2,000 rows cost no write and little time", () => {
    const s = setup();
    expect(s.merge()).toEqual({ moved: 0, doubles: 0 });
    s.db.transaction(() => { for (let i = 0; i < 2000; i++) s.add("W", { title: `t${i}` }); })();
    const changes = s.db.query("SELECT total_changes() AS n").get();
    const t0 = performance.now();
    expect(s.merge()).toEqual({ moved: 0, doubles: 0 });
    const ms = performance.now() - t0;
    console.log(`idle pass over 2,000 rows: ${ms.toFixed(2)} ms`);
    expect(ms).toBeLessThan(100);
    expect(s.db.query("SELECT total_changes() AS n").get()).toEqual(changes!);
    expect(existsSync(s.copy)).toBe(false);
  });
});

describe("the key of a folder", () => {
  test("alias, then a known key, then the same folder's key; without a folder, or in another one, as given", () => {
    const s = setup();
    expect(canonKey(s.db, s.L, s.other, fold)).toBe(s.L);
    s.add("W");
    expect(canonKey(s.db, s.L, s.other, fold)).toBe(s.W);
    expect(canonKey(s.db, s.L, s.other, () => false)).toBe(s.L);
    expect(canonKey(s.db, s.L)).toBe(s.L);
    s.add("L");
    expect(canonKey(s.db, s.L, s.other, fold)).toBe(s.L);
    s.merge();
    expect(canonKey(s.db, s.L)).toBe(s.W);
  });

  test("two folders whose keys differ in letter case only stay two projects, asked of the real disk", () => {
    const s = setup();
    const [first, second] = [join(s.top, "My App"), join(s.top, "my-app")];
    mkdirSync(first);
    mkdirSync(second);
    upsertTask(s.db, { project: projectKeyOf(first), cwd: first, title: "x", source: "manager" }, "host", 1);
    expect(projectKeyOf(first).toLowerCase()).toBe(projectKeyOf(second).toLowerCase());
    expect(canonKey(s.db, projectKeyOf(second), second)).toBe(projectKeyOf(second));
    expect(canonKey(s.db, projectKeyOf(second))).toBe(projectKeyOf(second));
  });

  test("a known key is not taken for a folder that is another key's: `My App` typed `my app` stays `My App`", () => {
    const s = twoApps();
    s.put(s.second, s.second);
    const [first, second] = [projectKeyOf(s.first), projectKeyOf(s.second)];
    expect(projectKeyOf(s.typed)).toBe(second);
    let asked = 0;
    const same = (a: string, b: string) => (asked++, fold(a, b));
    const answers = () => [projectKeyIn(s.db, s.typed, same), projectKeyIn(s.db, s.second, same), projectKeyIn(s.db, s.first, same)];
    expect(answers()).toEqual([first, second, first]);
    const once = asked;
    expect(answers()).toEqual([first, second, first]);
    expect(asked).toBe(once);
    expect(canonKey(s.db, second)).toBe(second);
  });

  test("a folder that is gone, an empty one and one never looked up: the key as given", () => {
    const s = setup();
    s.add("W");
    const gone = join(s.top, "Proj-Gone");
    s.run("UPDATE tasks SET project = ?, cwd = ?", projectKeyOf(gone), gone);
    const typed = join(s.top, "proj-gone");
    for (const cwd of [typed, "", "/Library/Containers/x", undefined]) expect(canonKey(s.db, projectKeyOf(typed), cwd)).toBe(projectKeyOf(typed));
  });

  test("the disk is asked once per key and folder, whatever it said; a missing folder is asked again", () => {
    const s = setup();
    s.add("W");
    const here = join(s.top, "P.roj");
    mkdirSync(here);
    const counted = (answer: boolean) => {
      let n = 0;
      return { same: () => (n++, answer), asked: () => n };
    };
    const [yes, no, missing] = [counted(true), counted(false), counted(false)];
    for (let i = 0; i < 3; i++) {
      expect(canonKey(s.db, s.L, here, yes.same)).toBe(s.W);
      expect(canonKey(s.db, s.L, here, no.same)).toBe(s.L);
      expect(canonKey(s.db, s.L, join(s.top, "not-there"), missing.same)).toBe(s.L);
    }
    expect([yes.asked(), no.asked(), missing.asked()]).toEqual([1, 1, 3]);
    // Rows of its own, then a merge, count at once.
    s.add("L");
    expect(canonKey(s.db, s.L, here, yes.same)).toBe(s.L);
    s.merge();
    expect(canonKey(s.db, s.L, here, no.same)).toBe(s.W);
  });

  test("a lookup reads the board's own tables only: news is no project, a missing news table fails nothing, a missing board table does", () => {
    const s = setup();
    s.news(s.W);
    expect(canonKey(s.db, s.L, s.other, fold)).toBe(s.L);
    expect(projectKeyIn(s.db, s.other, fold)).toBe(s.L);
    s.db.run("DROP TABLE central_news");
    s.add("W");
    expect(canonKey(s.db, s.W, s.cwd, fold)).toBe(s.W);
    expect(canonKey(s.db, s.L, s.other, fold)).toBe(s.W);
    expect(projectKeyIn(s.db, s.other, fold)).toBe(s.W);
    s.db.run("DROP TABLE owner_questions");
    expect(() => canonKey(s.db, s.L, s.other, fold)).toThrow("no such table: owner_questions");
  });

  test("a new row: the key the same folder has already, its own when the folder is another", () => {
    const s = setup();
    expect(projectKeyIn(s.db, s.cwd, fold)).toBe(projectKeyOf(s.cwd));
    s.add("W");
    expect(projectKeyIn(s.db, s.other, fold)).toBe(s.W);
    expect(projectKeyIn(s.db, s.other, () => false)).toBe(s.L);
    s.add("L");
    s.merge();
    expect(projectKeyIn(s.db, s.other, () => false)).toBe(s.W);
  });
});
