import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import type { Database } from "bun:sqlite";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { annotate, taskWords } from "../src/brain/brain.context.ts";
import type { MemoryItem } from "../src/brain/brain.memory.types.ts";
import { projectKeyOf } from "../src/host/pins.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { decisions } from "../src/tasks/tasks.decide.ts";
import { allHanging, hangingOf, type HangRow } from "../src/tasks/tasks.hanging.ts";
import { buildOpenSnapshot, openSnapshotPath, openTitles, OPEN_PER_KEY, OPEN_WORK_MAX, type OpenSnapshot } from "../src/tasks/tasks.open.ts";
import { applyStep, getTask, upsertTask, type NewTask } from "../src/tasks/tasks.store.ts";
import { fakeReg, MID } from "./tasks.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

const P = "-tmp-proj";
const DAY = 86_400_000;
const NOW = new Date(2026, 11, 27, 12).getTime();
const dbs: Database[] = [];
const tops: string[] = [];
afterEach(() => {
  setSystemTime();
  for (const top of tops.splice(0)) rmSync(top, { recursive: true, force: true });
  for (const d of dbs.splice(0)) {
    d.close();
    rmSync(dirname(d.filename), { recursive: true, force: true });
  }
});

function open(): Database {
  const db = openTasksDb(join(mkdtempSync(join(tmpdir(), "tasks-hanging-")), "tasks.db"));
  dbs.push(db);
  return db;
}
let ext = 0;
const add = (db: Database, t: Partial<NewTask> = {}, at = NOW) =>
  upsertTask(db, { project: P, cwd: "/tmp/proj", managerId: MID, title: `t${++ext}`, source: "manager", extId: `e${ext}`, ...t }, "t", at).task.id;
const request = (db: Database, t: Partial<NewTask> = {}, at = NOW) => add(db, { source: "owner", kind: "request", ...t }, at);
const run = (db: Database, taskId: number) =>
  db.run("INSERT INTO task_runs (manager_id, run_key, task_id, role, wstatus, link, started_at) VALUES (?,?,?,'coder','running','explicit',?)", [MID, `r${++ext}`, taskId, NOW]);
const endRuns = (db: Database) => db.run("UPDATE task_runs SET ended_at = ?", [NOW]);
const of = (db: Database, id: number): HangRow => allHanging(db, NOW).rows.find((r) => r.id === id)!;
const turnOf = (db: Database, id: number) => [of(db, id).turn, of(db, id).why];
const snapshot = (db: Database) => JSON.parse(buildOpenSnapshot(db)) as OpenSnapshot;

test("1: an old request keeps its place among newer tasks and more plan cards than a list holds", () => {
  const db = open();
  const old = request(db, {}, NOW - 5 * DAY);
  add(db, {}, NOW - DAY);
  add(db, {}, NOW - DAY);
  for (let i = 0; i < 60; i++) add(db, { kind: "plan", source: "auto" });
  const snap = snapshot(db);
  const list = snap.managers[MID]!;
  expect(list[0]).toMatchObject({ id: old, turn: "manager", pos: 1, of: 3, req: true });
  expect(list).toHaveLength(OPEN_PER_KEY);
  expect(snap.cut!.managers[MID]).toBe(13);
  expect(snap.cut!.projects[P]).toBe(13);
  expect(snap.counts!.managers[MID]).toMatchObject({ open: 3, material: 60 });
});

test("real work is cut at its own limit, never a request, and the order is in progress, priority, age", () => {
  const db = open();
  for (let i = 0; i < OPEN_WORK_MAX; i++) add(db, {}, NOW - DAY);
  const newest = request(db);
  const urgent = add(db, { priority: 0 });
  const going = add(db, { status: "in_progress", priority: 3 });
  const snap = snapshot(db);
  const list = snap.managers[MID]!;
  expect(list.slice(0, 2).map((t) => t.id)).toEqual([going, urgent]);
  expect(list.at(-1)).toMatchObject({ id: newest, pos: OPEN_WORK_MAX + 3, of: OPEN_WORK_MAX + 3 });
  expect(list).toHaveLength(OPEN_WORK_MAX + 1);
  expect(snap.cut!.managers[MID]).toBe(2);
});

test("the snapshot says what hangingOf says, per manager and per project", () => {
  const db = open();
  request(db);
  add(db, { status: "blocked", managerId: "other" });
  add(db, { kind: "research", source: "auto" });
  add(db, { project: "-elsewhere", status: "backlog" });
  const snap = snapshot(db);
  const brief = (rows: { id: number; turn?: string; pos?: number; of?: number }[]) => rows.map((r) => [r.id, r.turn, r.pos, r.of]);
  expect(brief(snap.managers[MID]!)).toEqual(brief(hangingOf(db, { managerId: MID, now: NOW }).rows));
  expect(brief(snap.projects[P]!)).toEqual(brief(hangingOf(db, { project: P, now: NOW }).rows));
  expect(snap.counts!.projects[P]).toEqual(hangingOf(db, { project: P, now: NOW }).counts);
});

test("2: a step with a live run makes its row in review working; after the run it is the manager's", () => {
  const db = open();
  const id = request(db, { status: "review" });
  const step = add(db, { parentId: id, status: "done" });
  run(db, step);
  expect(turnOf(db, id)).toEqual(["working", "a helper is working"]);
  endRuns(db);
  expect(turnOf(db, id)).toEqual(["manager", "in review, not closed"]);
});

test("3: a request in backlog is the manager's, put off it has a date, and a voided hold gives it back", () => {
  const db = open();
  const id = request(db, { status: "backlog" });
  expect(turnOf(db, id)).toEqual(["manager", "not started"]);
  const step = add(db, { parentId: id });
  const api = decisions({ db, host: fakeReg([]), log: () => {}, now: () => NOW, budgetPaused: () => false });
  const until = new Date(2027, 0, 5, 9).getTime();
  api.decide({ id, act: "later", until, from: "backlog", by: "owner:loopback" });
  expect(of(db, id)).toMatchObject({ turn: "until", why: "put off until 2027-01-05", until });
  expect(of(db, step)).toMatchObject({ turn: "until", until });
  for (const status of ["todo", "backlog"] as const) {
    const t = getTask(db, id)!;
    applyStep(db, t, { status, why: null, history: [{ kind: "status", field: "status", old: t.status, new: status }] }, "host", NOW);
  }
  expect(turnOf(db, id)).toEqual(["manager", "not started"]);
});

test("a kept request and its step are undecided, as is a backlog task nobody asked for", () => {
  const db = open();
  const id = request(db);
  const step = add(db, { parentId: id });
  const idle = add(db, { status: "backlog" });
  decisions({ db, host: fakeReg([]), log: () => {}, now: () => NOW, budgetPaused: () => false }).decide({ id, act: "keep", from: "todo", by: "owner:loopback" });
  expect(turnOf(db, id)).toEqual(["undecided", "kept without a date"]);
  expect(turnOf(db, step)).toEqual(["undecided", "kept without a date"]);
  expect(turnOf(db, idle)).toEqual(["undecided", "not decided yet"]);
});

describe("waiting on the owner", () => {
  test("4: an open question makes the task and its steps his", () => {
    const db = open();
    const id = request(db);
    const step = add(db, { parentId: id });
    db.run("INSERT INTO owner_questions (id, manager_id, project, task_id, text, asked_at) VALUES (7, ?, ?, ?, 'which?', ?)", [MID, P, id, NOW]);
    for (const row of [id, step]) expect(turnOf(db, row)).toEqual(["owner", "question Q-7 waits for the owner"]);
  });

  test("parked steps: a request is his only when all its open steps are", () => {
    const db = open();
    const id = request(db);
    const parked = add(db, { parentId: id, assigneeName: "owner" });
    add(db, { parentId: id, status: "done" });
    expect(turnOf(db, parked)).toEqual(["owner", "waits on the owner"]);
    expect(turnOf(db, id)).toEqual(["owner", "waits on the owner"]);
    add(db, { parentId: id });
    expect(of(db, id).turn).toBe("manager");
  });
});

test("5: plan cards, research cards and brain notes are material and not counted as open", () => {
  const db = open();
  const ids = [add(db, { kind: "plan", source: "auto" }), add(db, { kind: "research", source: "auto" }), add(db, { source: "brain", status: "backlog" })];
  expect(ids.map((i) => [of(db, i).turn, of(db, i).kind, of(db, i).pos])).toEqual([["material", "document", 0], ["material", "document", 0], ["material", "note", 0]]);
  expect(allHanging(db, NOW).counts).toEqual({ open: 0, working: 0, manager: 0, owner: 0, until: 0, undecided: 0, material: 3 });
});

test("6: an empty database counts nothing; 2,000 open rows take under 100 ms", () => {
  const db = open();
  expect(allHanging(db, NOW)).toEqual({ rows: [], counts: { open: 0, working: 0, manager: 0, owner: 0, until: 0, undecided: 0, material: 0 } });
  expect(snapshot(db)).toMatchObject({ managers: {}, projects: {}, counts: { managers: {}, projects: {} }, cut: { managers: {}, projects: {} } });
  db.transaction(() => {
    for (let i = 0; i < 2000; i++) add(db, i % 4 ? {} : { source: "owner", kind: "request", status: "backlog" });
  })();
  const start = performance.now();
  expect(allHanging(db, NOW).rows).toHaveLength(2000);
  expect(performance.now() - start).toBeLessThan(100);
});

test("7: a long blocked reason is cut at 80 characters; none says blocked", () => {
  const db = open();
  expect(of(db, add(db, { status: "blocked", why: "x".repeat(500) })).why).toBe(`blocked: ${"x".repeat(80)}…`);
  expect(of(db, add(db, { status: "blocked" })).why).toBe("blocked");
  expect(of(db, add(db, { status: "in_progress" })).why).toBe("in progress, nobody works on it");
});

/** Writes the snapshot of `db`, changed by `edit`, where the readers look for it. */
function publish(db: Database, edit: (s: OpenSnapshot) => OpenSnapshot = (s) => s): void {
  mkdirSync(dirname(openSnapshotPath()), { recursive: true });
  writeFileSync(openSnapshotPath(), JSON.stringify(edit(snapshot(db))));
}
function folder(name: string): string {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "tasks-hanging-dir-")));
  tops.push(top);
  mkdirSync(join(top, name));
  return join(top, name);
}
/** What a chat opened in `cwd` reads as its project's open work. */
const titlesIn = (cwd: string) => openTitles("projects", projectKeyOf(cwd), undefined, cwd);

test("8: a project key is compared as it is: another letter case is another list", () => {
  const db = open();
  const a = add(db, { project: "-Users-x-My-App" });
  add(db, { project: "-Users-x-my-app" });
  expect(hangingOf(db, { project: "-Users-x-My-App", now: NOW }).rows.map((r) => [r.id, r.of])).toEqual([[a, 1]]);
  expect(hangingOf(db, { project: "-USERS-x-my-app", now: NOW }).rows).toEqual([]);
  expect(Object.keys(snapshot(db).projects).sort()).toEqual(["-Users-x-My-App", "-Users-x-my-app"]);
});

test("a chat in `my-app` never reads the open work of `My App`", () => {
  const db = open();
  const first = folder("My App");
  const second = join(dirname(first), "my-app");
  mkdirSync(second);
  add(db, { project: projectKeyOf(first), cwd: first, title: "work of the first" });
  publish(db);
  expect(titlesIn(first)).toEqual(["work of the first"]);
  expect(titlesIn(second)).toEqual([]);
  expect(taskWords({ key: projectKeyOf(second), cwd: second }).has("first")).toBe(false);
});

// Two spellings are one folder only on a disk that folds letter case.
test.skipIf(!existsSync(process.cwd().toUpperCase()))("a chat in another spelling of the folder reads its open work; without its folder, or from an old file, nothing", () => {
  const db = open();
  const cwd = folder("proj");
  const other = join(dirname(cwd), "PROJ");
  add(db, { project: projectKeyOf(cwd), cwd: join(cwd, "gone"), title: "asked in a folder that is gone" });
  add(db, { project: projectKeyOf(cwd), cwd, title: "polish" });
  publish(db);
  expect(titlesIn(other)).toHaveLength(2);
  expect(taskWords({ key: projectKeyOf(other), cwd: other }).has("polish")).toBe(true);
  expect(openTitles("projects", projectKeyOf(other))).toEqual([]);
  const old = ({ aliases: _a, folders: _f, projects, ...s }: OpenSnapshot): OpenSnapshot =>
    ({ ...s, projects: Object.fromEntries(Object.entries(projects).map(([k, v]) => [k.toLowerCase(), v])) });
  publish(db, old);
  expect([titlesIn(cwd), titlesIn(other)]).toEqual([[], []]);
});

test.skipIf(!existsSync(process.cwd().toUpperCase()))("a chat opened as `my app` reads `My App`, not the `my-app` beside it that has its key", () => {
  const db = open();
  const first = folder("My App");
  const second = join(dirname(first), "my-app");
  mkdirSync(second);
  add(db, { project: projectKeyOf(first), cwd: first, title: "work of the first" });
  add(db, { project: projectKeyOf(second), cwd: second, title: "work of the second" });
  publish(db);
  expect(titlesIn(join(dirname(first), "my app"))).toEqual(["work of the first"]);
  expect(titlesIn(second)).toEqual(["work of the second"]);
  expect(titlesIn(first)).toEqual(["work of the first"]);
});

test("a merged key reads the open work of the key it went to", () => {
  const db = open();
  add(db, { title: "work" });
  db.run("INSERT INTO project_keys (alias, key) VALUES ('-tmp-PROJ', ?)", [P]);
  publish(db);
  expect(openTitles("projects", "-tmp-PROJ")).toEqual(["work"]);
  expect(openTitles("projects", "-tmp-Proj")).toEqual([]);
});

test("9: a minute later an unchanged board gives the same text", () => {
  const db = open();
  setSystemTime(NOW);
  request(db);
  add(db, { status: "blocked", why: "no access" });
  const first = buildOpenSnapshot(db);
  setSystemTime(NOW + 60_000);
  expect(buildOpenSnapshot(db)).toBe(first);
});

test("readers: titles skip material, and a list is cut short only when rows were left out", () => {
  const db = open();
  add(db, { title: "work" });
  add(db, { title: "a plan", kind: "plan", source: "auto" });
  const note = { id: "b1", text: "Owner decision on T-999", scope: "project", createdAt: "2026-12-09T08:00:00.000Z" } as MemoryItem;
  const closed = () => annotate([note], { key: P, cwd: tmpdir() })[0]!.closed;
  const write = (s: OpenSnapshot) => writeFileSync(openSnapshotPath(), JSON.stringify(s));
  const full = Array.from({ length: OPEN_PER_KEY + 1 }, (_, i) => ({ id: i + 1, title: "x", status: "todo" as const, priority: 2 as const }));
  const empty = { managers: {}, projects: {} };
  mkdirSync(dirname(openSnapshotPath()), { recursive: true });
  write(snapshot(db));
  expect(openTitles("projects", P)).toEqual(["work"]);
  write({ v: 1, managers: {}, projects: { [P]: full }, cut: empty });
  expect(closed()).toEqual(["T-999"]);
  write({ v: 1, managers: {}, projects: { [P]: full.slice(0, 1) }, cut: { managers: {}, projects: { [P]: 3 } } });
  expect(closed()).toBeUndefined();
});
