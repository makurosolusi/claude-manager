import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { buildJourneys } from "../src/board/journey.host.ts";import { JOURNEYS_OPEN_MAX } from "../src/board/journey.types.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { upsertTask } from "../src/tasks/tasks.store.ts";
import type { TaskSource, TaskStatus } from "../src/tasks/tasks.types.ts";
import { useTempHome } from "./test.home.ts";

// T-622: the card shows live owner work of this chat only; finished, closed and the manager's own tasks never head it.
const home = useTempHome();
const T0 = Date.parse("2026-12-01T10:00:00.000Z"); // test-only
const MID = "m-1";

function setup() {
  const db = openTasksDb(join(home.app, "tasks", "tasks.db"));
  let n = 0;
  const add = (title: string, status: TaskStatus, extra: { kind?: "request"; source?: TaskSource; parentId?: number; managerId?: string } = {}) =>
    upsertTask(db, { project: "pk", cwd: "/w", title, source: extra.source ?? "manager", managerId: extra.managerId ?? MID, status, extId: `x${++n}`, ...extra }, "test", T0 + n).task;
  const request = (title: string, status: TaskStatus, extra: { source?: TaskSource; managerId?: string } = {}) => add(title, status, { kind: "request", source: "owner", ...extra });
  return { db, add, request, journeys: () => buildJourneys(db, MID, T0 + 1000, { view: { state: "idle", reason: "ready", since: null, workers: 0, asks: 0 }, turnOpen: false, approvals: [] }) };
}

describe("buildJourneys picks live owner work only", () => {
  test("a request left in review with its one step done yields no card", () => {
    const s = setup();
    const r = s.request("Next up card: make it a widget", "review");
    s.add("Build it", "done", { parentId: r.id });
    expect(s.journeys()).toEqual([]);
  });

  test("closed and cancelled requests yield no card; a live one does", () => {
    const s = setup();
    s.request("Old work", "done");
    s.request("Dropped work", "cancelled");
    const live = s.request("Add login", "in_progress");
    s.add("Build form", "in_progress", { parentId: live.id });
    s.add("Check it", "todo", { parentId: live.id });
    const js = s.journeys();
    expect(js.map((j) => [j.title, j.state, j.done, j.total])).toEqual([["Add login", "paused", 0, 2]]); // begun, and no helper runs
  });

  test("the manager's internal tasks yield no headline, nor does a request the manager made itself", () => {
    const s = setup();
    s.add("Internal refactor", "in_progress");
    s.add("Internal sub-task", "todo");
    s.add("Manager-made request", "in_progress", { kind: "request", source: "manager" });
    expect(s.journeys()).toEqual([]);
  });

  test("only tasks filed under the owner's request are its steps", () => {
    const s = setup();
    const r = s.request("Fix login", "in_progress");
    s.add("Its step", "in_progress", { parentId: r.id });
    s.add("Internal task", "in_progress");
    const [j] = s.journeys();
    expect(j!.title).toBe("Fix login");
    expect(j!.steps.map((x) => x.title)).toEqual(["Its step"]);
  });

  test("a plan under a request is not one of its steps", () => {
    const s = setup();
    const r = s.request("Fix login", "in_progress");
    s.add("Build", "done", { parentId: r.id });
    s.add("Check", "todo", { parentId: r.id });
    for (let i = 0; i < 3; i++) upsertTask(s.db, { project: "pk", cwd: "/w", title: `plan ${i}`, source: "auto", kind: "plan", status: "todo", parentId: r.id, extId: `d${i}` }, "test", T0);
    const [j] = s.journeys();
    expect([j!.done, j!.total, j!.steps.map((x) => x.title)]).toEqual([1, 2, ["Build", "Check"]]);
  });

  test("stale open requests do not take the live slots; another chat's requests never show", () => {
    const s = setup();
    for (let i = 0; i < 5; i++) s.add("done step", "done", { parentId: s.request(`Stale ${i}`, "review").id });
    s.request("Other chat", "in_progress", { managerId: "m-2" });
    const live = s.request("Live work", "todo");
    s.add("Do it", "todo", { parentId: live.id });
    const js = s.journeys();
    expect(js.map((j) => j.title)).toEqual(["Live work"]);
    expect(js.length).toBeLessThanOrEqual(JOURNEYS_OPEN_MAX);
  });

  test("a held request stays listed and carries its date, only while it is in the backlog", () => {
    const s = setup();
    const later = s.request("Put off", "backlog");
    const kept = s.request("Kept", "backlog");
    const resumed = s.request("Resumed", "todo");
    for (const [id, until] of [[later.id, T0 + 90_000], [kept.id, null], [resumed.id, null]] as const)
      s.db.run("INSERT INTO task_holds (task_id, until, from_status, by, at) VALUES (?, ?, 'todo', 'owner', ?)", [id, until, T0]);
    expect(s.journeys().map((j) => [j.title, j.held])).toEqual([["Resumed", undefined], ["Kept", { until: null }], ["Put off", { until: T0 + 90_000 }]]);
  });

  test("six live requests show, newest first", () => {
    const s = setup();
    for (let i = 1; i <= 7; i++) s.request(`Live work ${i}`, "todo");
    expect(s.journeys().map((j) => j.title)).toEqual([7, 6, 5, 4, 3, 2].map((i) => `Live work ${i}`));
  });
});
