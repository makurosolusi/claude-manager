// C13 and C8: what became of each message of the owner, and what a request cost, from the records only.
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { buildFates } from "../src/board/journey.fate.ts";
import { buildJourneys, type JourneyChat } from "../src/board/journey.host.ts";
import type { MessageFate } from "../src/board/journey.types.ts";
import { openDb } from "../src/db/db.schema.ts";
import { requestCost, withRequestCost } from "../src/server/request.cost.ts";
import { capture, fileRows } from "../src/tasks/tasks.inbox.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { upsertRun, upsertTask } from "../src/tasks/tasks.store.ts";
import type { TaskStatus } from "../src/tasks/tasks.types.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
const T0 = Date.parse("2026-12-01T10:00:00.000Z"); // test-only
const MIN = 60_000;
const MID = "m-1";
const CHAT: JourneyChat = { view: { state: "idle", reason: "ready", since: null, workers: 0, asks: 0 }, turnOpen: false, approvals: [] };
let dbs = 0;

function setup() {
  const db = openTasksDb(join(home.app, "tasks", `tasks${++dbs}.db`));
  const usage = openDb(join(home.app, `data${dbs}.db`));
  const say = (uuid: string, text: string, min: number) => {
    const { id } = capture(db, { managerId: MID, project: "pk", cwd: "/w", uuid, text, channel: "web" }, T0 + min * MIN);
    usage.run("INSERT INTO prompts (uuid, session_id, ts, source) VALUES (?,?,?,'sdk')", [uuid, MID, new Date(T0 + min * MIN).toISOString()]);
    return id!;
  };
  const file = (id: number, title: string) => fileRows({ db, now: () => T0 }, { ids: [id], action: "task", title, force: true, by: "manager:1" }).task!;
  const move = (id: number, status: TaskStatus, min = 0) => db.run("UPDATE tasks SET status = ?, done_at = ? WHERE id = ?", [status, status === "done" ? T0 + min * MIN : null, id]);
  const run = (taskId: number, agentId: string | null, from: number, to: number | null) => {
    upsertRun(db, { managerId: MID, runKey: `k${taskId}${agentId}${from}`, taskId, agentId, name: null, role: "coder", model: null, wstatus: "completed", link: "explicit", rid: null, commits: [], evidence: null, startedAt: T0 + from * MIN });
    if (to !== null) db.run("UPDATE task_runs SET ended_at = ? WHERE run_key = ?", [T0 + to * MIN, `k${taskId}${agentId}${from}`]);
  };
  let n = 0;
  const paid = (min: number, usd: number | null, agentId: string | null = null) => usage.run(`INSERT INTO requests (message_id, session_id, agent_id, ts, model, input, cache_5m, cache_1h, cache_read, output, thinking, web_search, cost_usd, pricing_version, is_sidechain)
    VALUES (?,?,?,?,'m',0,0,0,0,0,0,0,?,'v',0)`, [`r${++n}`, MID, agentId, new Date(T0 + min * MIN).toISOString(), usd]);
  const fates = (chat: Partial<JourneyChat> = {}) => buildFates(db, MID, { ...CHAT, ...chat });
  const cost = () => { const f = fates().findLast((x) => x.costRefs); return f?.costRefs && requestCost(usage, f.costRefs); };
  return { db, usage, say, file, move, run, paid, fates, cost };
}
const words = (f: MessageFate[]) => f.map((x) => [x.uuid, x.state]);

describe("the fate of a message (C13)", () => {
  test("noted, taken up, worked on, done: from the inbox row and the request's state", () => {
    const s = setup();
    const id = s.say("u1", "add a login page please", 0);
    expect(s.fates()).toEqual([{ uuid: "u1", at: T0, state: "unfiled" }]);
    const t = s.file(id, "Add a login page");
    expect(words(s.fates())).toEqual([["u1", "next"]]);
    expect(words(s.fates({ turnOpen: true }))).toEqual([["u1", "working"]]);
    s.move(t.id, "done", 5);
    expect(words(s.fates())).toEqual([["u1", "done"]]);
    s.move(t.id, "review");
    expect(words(s.fates())).toEqual([["u1", "checking"]]);
  });
  test("nothing for a question, a dropped note or another chat's message", () => {
    const s = setup();
    fileRows({ db: s.db, now: () => T0 }, { ids: [s.say("q", "why is the build red today", 0)], action: "question", answer: "A test fails on the date.", force: true, by: "manager:1" });
    fileRows({ db: s.db, now: () => T0 }, { ids: [s.say("d", "never mind this one please", 1)], action: "drop", by: "manager:1" });
    capture(s.db, { managerId: "m-2", project: "pk", cwd: "/w", uuid: "o", text: "something for the other chat", channel: "web" }, T0);
    expect(s.fates()).toEqual([]);
  });
});

describe("what a request cost (C8, S7)", () => {
  /** One request of 10 minutes: two helpers, a turn of the chat for it and one after his next message. */
  const done = () => {
    const s = setup();
    const t = s.file(s.say("u1", "add a login page please", 0), "Add a login page");
    s.run(t.id, "a1", 1, 5);
    s.run(t.id, "a2", 2, 6);
    s.paid(1, 1);
    s.paid(3, 2, "a1");
    s.paid(4, 1, "a2");
    s.paid(9, 0.1);
    s.move(t.id, "done", 10);
    s.say("u2", "now something else entirely", 20);
    s.paid(21, 50);
    return { s, t };
  };
  test("its helpers plus the chat's turns up to his next message", () => {
    expect(done().s.cost()).toEqual({ usd: 4.1, helpers: 2, about: false });
  });
  test("about, when a helper or a turn also worked on something else", () => {
    const { s } = done();
    const other = upsertTask(s.db, { project: "pk", cwd: "/w", title: "Other work", source: "manager", managerId: MID, status: "in_progress", extId: "o1" }, "test", T0).task;
    s.run(other.id, "a9", 8, 9);
    expect(s.cost()).toEqual({ usd: 4.1, helpers: 2, about: true });
    const again = done().s;
    again.usage.run("INSERT INTO prompts (uuid, session_id, ts, source) VALUES ('yes', ?, ?, 'sdk')", [MID, new Date(T0 + 2 * MIN).toISOString()]);
    expect(again.cost()?.about).toBe(true);
    const report = done().s;
    report.usage.run("INSERT INTO prompts (uuid, session_id, ts, source) VALUES ('n', ?, ?, 'task-notification')", [MID, new Date(T0 + 2 * MIN).toISOString()]);
    expect(report.cost()?.about).toBe(false);
  });
  test("nothing when it cannot be told: no price, a helper not recorded yet, a run without an id, no turn", () => {
    const unpriced = done().s;
    unpriced.paid(3, null, "a1");
    expect(unpriced.cost()).toBeUndefined();
    const missing = done();
    missing.s.run(missing.t.id, "a3", 3, 4);
    expect(missing.s.cost()).toBeUndefined();
    const noId = done();
    noId.s.run(noId.t.id, null, 3, 4);
    expect(noId.s.cost()).toBeUndefined();
    const noTurn = done().s;
    noTurn.usage.run("DELETE FROM requests WHERE agent_id IS NULL");
    expect(noTurn.cost()).toBeUndefined();
  });
  test("a turn after it was closed is not its own, though he wrote nothing since", () => {
    const s = setup();
    const t = s.file(s.say("u1", "add a login page please", 0), "Add a login page");
    s.paid(1, 1);
    s.move(t.id, "done", 2);
    s.paid(2.5, 0.5); // the closing words
    s.usage.run("INSERT INTO prompts (uuid, session_id, ts, source) VALUES ('job', ?, ?, 'sdk')", [MID, new Date(T0 + 60 * MIN).toISOString()]);
    s.paid(61, 9);
    expect(s.cost()).toEqual({ usd: 1.5, helpers: 0, about: false });
  });
  test("a message no turn took up yet starts nothing: what runs is still for the one before, and no turn is counted twice", () => {
    const s = setup();
    const t = s.file(s.say("u1", "add a login page please", 0), "Add a login page");
    s.say("u2", "and then the shop page too", 2);
    s.usage.run("DELETE FROM prompts WHERE uuid = 'u2'");
    const again = s.say("u3", "the login page also needs a logo", 4);
    fileRows({ db: s.db, now: () => T0 }, { ids: [again], action: "merge", into: t.id, by: "manager:1" });
    s.paid(1, 1);
    s.paid(3, 1);
    s.paid(5, 1);
    s.move(t.id, "done", 6);
    expect(s.cost()).toEqual({ usd: 3, helpers: 0, about: false });
  });
  test("the running card gets it too, and where it is recorded never reaches the page", () => {
    const s = setup();
    const t = s.file(s.say("u1", "add a login page please", 0), "Add a login page");
    s.run(t.id, "a1", 1, null);
    s.paid(1, 1);
    s.paid(2, 0.25, "a1");
    const board = { managerId: MID, at: "x", now: [], steps: [], debt: [], card: null, journeys: buildJourneys(s.db, MID, T0 + 3 * MIN, CHAT), fates: s.fates() };
    const out = withRequestCost(s.usage, board);
    expect(out.journeys![0]!.cost).toEqual({ usd: 1.25, helpers: 1, about: false });
    expect(JSON.stringify(out)).not.toContain("costRefs");
    expect(JSON.stringify(out)).not.toContain('"a1"');
  });
});
