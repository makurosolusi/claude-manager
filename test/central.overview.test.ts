import type { Database } from "bun:sqlite";
import { afterAll, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync,mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { centralVerbs, type CentralDeps } from "../src/host/central.ts";
import { centralOverview, OVERVIEW_LINE_MAX, OVERVIEW_PROJECTS_MAX, OVERVIEW_TASKS_MAX } from "../src/host/central.overview.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { projectKeyOf } from "../src/host/pins.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";

// `central.overview` over records, registered folders and a real tasks.db in a temp dir; brain notes are injected.

const root = mkdtempSync(join(tmpdir(), "central-overview-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const dir = (name: string) => {
  const p = join(root, name);
  mkdirSync(p, { recursive: true });
  return p;
};
const T0 = Date.parse("2026-12-21T08:00:00Z"); // test-only clock
const rec = (id: string, cwd: string, o: Partial<ManagerRecord> = {}): ManagerRecord => ({
  id, cwd, projectKey: projectKeyOf(cwd), brainKey: projectKeyOf(cwd), agent: "manager", mode: "chat", pinned: false, status: "waiting", transcriptPath: null,
  createdAt: new Date(T0).toISOString(), lastEventAt: null, pid: 1, exit: null, restarts: [], ...o,
});

let db: Database;
let n = 0;
beforeEach(() => void (db = openTasksDb(join(root, `t${n++}`, "tasks.db"))));
const addTask = (project: string, title: string, status = "todo", priority = 2, cwd = "/p") =>
  db.run("INSERT INTO tasks (project, cwd, manager_id, scope, title, status, priority, source, created_at, updated_at) VALUES (?,?,'m','p',?,?,?,'manager',1,1)", [project, cwd, title, status, priority]);

const shop = dir("shop"), blog = dir("blog"), idle = dir("idle-folder"), centralDir = dir("central");
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();

test("lists every project but Central's: manager, open tasks (most urgent first), reports and masked short notes", () => {
  const list = [
    rec("c", centralDir, { central: true, lastEventAt: at(9) }),
    rec("s", shop, { label: "imac · shop", pinned: true, status: "working", lastEventAt: at(5) }),
    rec("s-old", shop, { lastEventAt: at(1) }),
    rec("b", blog, { lastEventAt: at(7) }),
  ];
  const k = projectKeyOf(shop);
  addTask(k, "low one", "todo", 3);
  addTask(k, "urgent one", "in_progress", 0);
  addTask(k, "finished", "done", 0);
  for (let i = 0; i < 6; i++) addTask(k, `more ${i}`, "backlog", 3);
  const long = `x${"y".repeat(OVERVIEW_LINE_MAX * 2)}`;
  const o = centralOverview({
    list: () => list, folders: () => [idle, shop], db, log: () => undefined,
    reports: (key) => (key === k ? ["done: checkout fixed"] : []),
    notes: (key) => (key === k ? ["password=hunter2hunter2 in .env", long] : []),
  });
  expect(o.more).toBe(0);
  expect(o.projects.map((p) => p.project)).toEqual(["blog", "shop", "idle-folder"]);
  const s = o.projects[1]!;
  expect(s.manager).toEqual({ id: "s", label: "imac · shop", status: "working", lastActivity: at(5) });
  expect(s.openTasks).toBe(8);
  expect(s.topTasks).toHaveLength(OVERVIEW_TASKS_MAX);
  expect(s.topTasks[0]).toMatch(/^T-\d+ \[in_progress\] urgent one$/);
  expect(s.reports).toEqual(["done: checkout fixed"]);
  expect(s.notes[0]).not.toContain("hunter2hunter2");
  expect(s.notes[1]!.length).toBeLessThanOrEqual(OVERVIEW_LINE_MAX);
  expect(o.projects[2]).toMatchObject({ manager: null, openTasks: 0, topTasks: [] });
});

test(`caps the list at ${OVERVIEW_PROJECTS_MAX} projects and counts the rest; a broken folder list or brain still answers`, () => {
  const folders = Array.from({ length: OVERVIEW_PROJECTS_MAX + 3 }, (_, i) => dir(`p${i}`));
  const logs: string[] = [];
  const o = centralOverview({ list: () => [], folders: () => folders, db, log: (l) => logs.push(l), reports: () => [], notes: () => { throw new Error("broken brain"); } });
  expect(o.projects).toHaveLength(OVERVIEW_PROJECTS_MAX);
  expect(o.more).toBe(3);
  expect(o.projects.every((p) => p.notes.length === 0)).toBe(true);
  expect(logs.some((l) => l.includes("broken brain"))).toBe(true);
  const none = centralOverview({ list: () => [rec("s", shop)], folders: () => { throw new Error("no data.db"); }, db: null, log: (l) => logs.push(l), reports: () => [] , notes: () => [] });
  expect(none.projects.map((p) => p.project)).toEqual(["shop"]);
});

// Two spellings are one folder only on a disk that folds letter case.
test.skipIf(!existsSync(root.toUpperCase()))("a folder registered in another spelling adds no second project, not even for Central's own, and shows the rows its project has", () => {
  const see = (list: ManagerRecord[], folders: string[]) => centralOverview({ list: () => list, folders: () => folders, db, log: () => undefined, reports: () => [], notes: () => [] }).projects.map((p) => [p.cwd, p.openTasks]);
  const up = (p: string) => join(root, p.slice(root.length + 1).toUpperCase());
  addTask(projectKeyOf(shop), "one", "todo", 2, shop);
  expect(see([rec("c", centralDir, { central: true }), rec("s", shop)], [up(shop), up(centralDir), blog, up(blog)])).toEqual([[shop, 1], [blog, 0]]);
  expect(see([], [up(shop)])).toEqual([[up(shop), 1]]);
  // The same key but for letter case, and another folder: both stay.
  dir("a-b"), dir("A.B");
  expect(see([], [join(root, "a-b"), join(root, "A.B")])).toHaveLength(2);
});

test("a folder whose key differs from another's in letter case only shows its own rows, not that one's", () => {
  const [first, second] = [dir("My App"), dir("my-app")];
  addTask(projectKeyOf(first), "one", "todo", 2, first);
  const o = centralOverview({ list: () => [rec("s", second)], folders: () => [first], db, log: () => undefined, reports: () => [], notes: () => [] });
  expect(o.projects.map((p) => [p.cwd, p.openTasks, p.topTasks.length]).toSorted()).toEqual([[first, 1, 1], [second, 0, 0]].toSorted());
});

test("the verb serves Central and the owner, refuses another manager, and shows reports filed through central.report", async () => {
  const list = [rec("c", centralDir, { central: true }), rec("s", shop)];
  const reg: CentralDeps["reg"] = {
    list: () => list, managerIdle: () => false, send: async () => undefined, workerControl: () => ({ note: async () => undefined }),
    start: async () => { throw new Error("not used"); }, markCentral: async () => { throw new Error("not used"); },
    recordExit: (id) => list.find((m) => m.id === id)!,
  };
  const v = centralVerbs({ reg, paused: () => false, db, folders: () => [], log: () => undefined, notes: () => [] });
  await v["central.report"]({ managerId: "s", kind: "done", title: "checkout fixed" });
  expect(v["central.overview"]({ managerId: "c" }).projects[0]!.reports).toEqual(["done: checkout fixed"]);
  expect(v["central.overview"]({}).projects).toHaveLength(1);
  expect(() => v["central.overview"]({ managerId: "s" })).toThrow("only Central");
});
