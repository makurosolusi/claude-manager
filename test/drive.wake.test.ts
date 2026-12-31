import type { Database } from "bun:sqlite";
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { drivableTasks, DriveWake } from "../src/host/drive.wake.ts";
import { hangingOf } from "../src/tasks/tasks.hanging.ts";
import { ownerSaid } from "../src/tasks/tasks.proof.ts";
import { addQuestion, answerQuestion, closeQuestion } from "../src/tasks/questions.store.ts";
import { upsertRun } from "../src/tasks/tasks.store.ts";
import { DRIVE_GAP_MIN, DRIVE_IDLE_MIN, DRIVE_MAX_NO_PROGRESS, DRIVE_TEXT_STALE, taskSig } from "../src/host/drive.rules.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import type { ManagerRegistry } from "../src/host/manager.registry.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";

// Drive over a fake registry and a real tasks.db in a temp dir; the clock is injected and tick() is called by hand.

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const T0 = Date.parse("2026-12-18T08:00:00.000Z"); // test-only clock
const root = mkdtempSync(join(tmpdir(), "drive-wake-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let db: Database;
let n = 0;
beforeEach(() => { db = openTasksDb(join(root, `t${n++}`, "tasks.db")); });

const addTask = (managerId: string, o: { status?: string; assignee?: string | null; title?: string } = {}) =>
  db.query<{ id: number }, [string, string, string, string | null, number]>(
    "INSERT INTO tasks (project, cwd, manager_id, scope, title, status, source, assignee_name, created_at, updated_at) VALUES ('p','/p',?,'p',?,?,'manager',?,1,?) RETURNING id",
  ).get(managerId, o.title ?? "do it", o.status ?? "todo", o.assignee ?? null, T0)!.id;

function rec(id: string, o: Partial<ManagerRecord> = {}): ManagerRecord {
  return {
    id, cwd: resolve(`/tmp/proj-${id}`), projectKey: "k", brainKey: "k", agent: "manager", mode: "chat", pinned: true, status: "waiting", transcriptPath: null,
    createdAt: new Date(T0).toISOString(), lastEventAt: new Date(T0).toISOString(), pid: 1, exit: null, restarts: [], lastTurnOk: true, ...o,
  };
}

function setup(managers: ManagerRecord[], o: { on?: boolean; driveOn?: boolean; paused?: boolean; busy?: boolean; sendFails?: boolean; sendHangs?: boolean } = {}) {
  const sent: { id: string; text: string; from: string }[] = [];
  const records: { kind: string; detail: string }[] = [];
  const logs: string[] = [];
  const clock = { now: T0 + DRIVE_IDLE_MIN * MIN };
  const registry = {
    list: () => managers.map((m) => ({ ...m })),
    send: async (id: string, text: string, _uuid: string, from: string) => {
      if (o.sendFails) throw new Error("spawn failed");
      sent.push({ id, text, from });
      if (o.sendHangs) await new Promise(() => undefined);
    },
    waitingOn: () => (o.busy ? { kind: "timer", due: "x", label: "automatic resume" } : null),
  } as unknown as ManagerRegistry;
  const drive = new DriveWake({
    registry, db, log: (l) => logs.push(l), now: () => clock.now, autopilot: () => o.on ?? true, driveOn: () => o.driveOn ?? true,
    resumer: { wake: async () => true }, paused: () => o.paused ?? false,
    record: async (kind, _project, detail) => void records.push({ kind, detail }),
  });
  return { drive, sent, records, logs, clock };
}

const state = () => db.query("SELECT * FROM drive_state WHERE manager_id = 'a'").get();
const step = (parentId: number, status: string, assignee: string | null = null) => {
  const id = addTask("a", { status, assignee });
  db.run("UPDATE tasks SET parent_id = ? WHERE id = ?", [parentId, id]);
  return id;
};

const untouched = (count: number) => Array.from({ length: count }, (_, i) => addTask("a", { status: "backlog", title: `old ${i}` }));
/** The tasks a wake text names, in its order. */
const namedIn = (text: string) => [...text.matchAll(/T-(\d+) "/g)].map((x) => Number(x[1]));

describe("DriveWake", () => {
  test("wakes an idle manager once with an app turn and records it; no second wake inside the gap", async () => {
    addTask("a");
    const s = setup([rec("a")]);
    await s.drive.tick();
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]).toMatchObject({ id: "a", from: "app" });
    expect(s.sent[0]!.text).toContain("not an owner order");
    expect(s.records).toEqual([{ kind: "driven", detail: "woke manager a with 1 open task" }]);
    expect(s.logs).toContain("manager a: drive woke it (1 open)");
    s.clock.now += DRIVE_GAP_MIN * MIN - 1;
    await s.drive.tick();
    expect(s.sent).toHaveLength(1);
  });

  test("names a light request before a hard one in progress", async () => {
    const hard = addTask("a", { status: "in_progress" });
    const light = addTask("a");
    for (const [id, minutes] of [[hard, 240], [light, 15]] as const) db.run("UPDATE tasks SET source = 'owner', kind = 'request', est_min = ? WHERE id = ?", [minutes, id]);
    const s = setup([rec("a")]);
    await s.drive.tick();
    expect(namedIn(s.sent[0]!.text)).toEqual([light, hard]);
  });

  test("a reminder or any other turn moves lastEventAt, so Drive does not double-wake", async () => {
    addTask("a");
    const m = rec("a");
    const s = setup([m]);
    m.lastEventAt = new Date(T0 + DRIVE_IDLE_MIN * MIN - 1000).toISOString(); // a turn just ended
    await s.drive.tick();
    expect(s.sent).toHaveLength(0);
  });

  test("never wakes for owner rows, a working row, documents, or 2,000 closed ones", async () => {
    addTask("a", { assignee: "owner" });
    const running = addTask("a", { status: "in_progress" });
    upsertRun(db, { managerId: "a", runKey: "r1", taskId: running, agentId: "r1", name: null, role: "coder", model: null, wstatus: "running", link: "explicit", rid: null, startedAt: T0, evidence: null, commits: [] });
    db.run("UPDATE tasks SET kind = 'plan' WHERE id = ?", [addTask("a", { status: "backlog" })]);
    db.transaction(() => { for (let i = 0; i < 2000; i++) addTask("a", { status: "done" }); })();
    const s = setup([rec("a")]);
    s.clock.now = T0 + 30 * DAY;
    await s.drive.tick();
    expect(s.sent).toHaveLength(0);
  });

  test("todo, blocked, a step in review and a row in progress are all named, in hangingOf order", async () => {
    const todo = addTask("a", { title: "Todo one" });
    const blocked = addTask("a", { status: "blocked", title: "Blocked one" });
    db.run("UPDATE tasks SET why = 'no access' WHERE id = ?", [blocked]);
    const parent = addTask("a", { status: "done" });
    const review = step(parent, "review");
    const going = addTask("a", { status: "in_progress", title: "Going one" });
    expect(drivableTasks(db, "a").map((t) => t.id)).toEqual([going, todo, blocked, review]);
    const s = setup([rec("a")]);
    await s.drive.tick();
    expect(s.sent[0]!.text).toContain(`Next: T-${going} "Going one" [in progress]; T-${todo} "Todo one" [todo]; T-${blocked} "Blocked one" [blocked: no access]. `);
    expect(s.sent[0]!.text).toContain(`Finished but not closed: T-${review} "do it". `);
  });

  test("a restart between two wakes keeps the gap, the day count and the lack of progress", async () => {
    addTask("a");
    const first = setup([rec("a")]);
    await first.drive.tick();
    const again = setup([rec("a")]);
    await again.drive.tick();
    expect(again.sent).toHaveLength(0);
    expect(again.drive.waitingOn("a")).not.toBeNull();
    again.clock.now += DRIVE_GAP_MIN * MIN;
    await again.drive.tick();
    expect(state()).toMatchObject({ count: 2, no_progress: 1 });
  });

  test("after it stopped, a word of the owner wakes it again; the standing row says since when", async () => {
    const id = addTask("a");
    const s = setup([rec("a")]);
    for (let i = 0; i < DRIVE_MAX_NO_PROGRESS + 1; i++) {
      await s.drive.tick();
      s.clock.now += 80 * MIN;
    }
    expect(state()).toMatchObject({ no_progress: 3 });
    expect(hangingOf(db, { managerId: "a", now: s.clock.now }).rows[0]!.why).toBe(`not started, standing still since ${new Date(T0).toLocaleDateString("sv-SE")}`);
    ownerSaid(db, "a", s.clock.now);
    await s.drive.tick();
    expect(s.sent).toHaveLength(DRIVE_MAX_NO_PROGRESS + 1);
    expect(state()).toMatchObject({ no_progress: 0 });
    db.run("UPDATE tasks SET updated_at = ? WHERE id = ?", [s.clock.now + 1, id]);
    expect(hangingOf(db, { managerId: "a", now: s.clock.now }).rows[0]!.why).toBe("not started");
  });

  test("an item 14 days in backlog is named once, and again 14 days after it was touched", async () => {
    const id = addTask("a", { status: "backlog", title: "Old idea" });
    const s = setup([rec("a")]);
    s.clock.now = T0 + 14 * DAY - 1;
    await s.drive.tick();
    expect(s.sent).toHaveLength(0);
    s.clock.now = T0 + 14 * DAY;
    await s.drive.tick();
    expect(s.sent[0]!.text).toContain(`Not touched for 14 days: T-${id} "Old idea". Decide each now`);
    expect(s.records).toEqual([{ kind: "driven", detail: "woke manager a with 1 untouched task" }]);
    expect(state()).toMatchObject({ sig: null, no_progress: 0, woke_at: 0, count: 1 });
    s.clock.now += DAY;
    await s.drive.tick();
    expect(s.sent).toHaveLength(1);
    db.run("UPDATE tasks SET updated_at = ? WHERE id = ?", [s.clock.now, id]);
    s.clock.now += 14 * DAY;
    await s.drive.tick();
    expect(s.sent).toHaveLength(2);
  });

  test("untouched items ride on the next wake", async () => {
    addTask("a");
    const old = addTask("a", { status: "backlog" });
    const s = setup([rec("a")]);
    s.clock.now = T0 + 15 * DAY;
    await s.drive.tick();
    expect(s.sent).toHaveLength(1);
    expect(s.sent[0]!.text).toContain("Next: ");
    expect(s.sent[0]!.text).toContain(`Not touched for 14 days: T-${old} `);
  });

  test("where Drive stopped, the manager's own old row comes back as untouched, once", async () => {
    const id = addTask("a");
    const s = setup([rec("a")]);
    s.clock.now = T0 + 30 * DAY;
    for (let i = 0; i < 6; i++) {
      await s.drive.tick();
      s.clock.now += 80 * MIN;
    }
    expect(s.sent).toHaveLength(DRIVE_MAX_NO_PROGRESS + 1);
    expect(s.sent.at(-1)!.text).toContain(`Not touched for 14 days: T-${id} `);
    expect(state()).toMatchObject({ no_progress: 3 });
  });

  test("a send that fails keeps the old progress, uses a slot and leaves the bundle to be said again", async () => {
    addTask("a");
    addTask("a", { status: "backlog" });
    const s = setup([rec("a")], { sendFails: true });
    s.clock.now = T0 + 15 * DAY;
    await s.drive.tick();
    expect(state()).toMatchObject({ count: 1, no_progress: 0, sig: null, woke_at: 0, next_at: s.clock.now + DRIVE_GAP_MIN * MIN });
    expect(db.query("SELECT * FROM task_reminded").all()).toEqual([]);
  });

  test("a host that dies during the send: no second wake inside the gap, and the next one names the untouched rows, once", async () => {
    const id = addTask("a", { status: "backlog" });
    const named = `Not touched for 14 days: T-${id} `;
    const died = setup([rec("a")], { sendHangs: true });
    died.clock.now = T0 + 15 * DAY;
    void died.drive.tick();
    await Bun.sleep(0);
    expect(died.sent).toHaveLength(1);
    const next = setup([rec("a")]);
    next.clock.now = died.clock.now + DRIVE_GAP_MIN * MIN - 1;
    await next.drive.tick();
    expect(next.sent).toHaveLength(0);
    next.clock.now++;
    await next.drive.tick();
    expect(next.sent.map((x) => x.text)).toEqual([expect.stringContaining(named)]);
    next.clock.now += DAY;
    await next.drive.tick();
    expect(next.sent).toHaveLength(1);
  });

  test("untouched rows of a send that failed are named by the next one", async () => {
    const id = addTask("a", { status: "backlog" });
    const failing = setup([rec("a")], { sendFails: true });
    failing.clock.now = T0 + 15 * DAY;
    await failing.drive.tick();
    const s = setup([rec("a")]);
    s.clock.now = failing.clock.now + DRIVE_GAP_MIN * MIN;
    await s.drive.tick();
    expect(s.sent[0]!.text).toContain(`Not touched for 14 days: T-${id} `);
  });

  test("200 untouched rows are one wake that names the first and counts the rest", async () => {
    db.transaction(() => { for (let i = 0; i < 200; i++) addTask("a", { status: "backlog", title: `${i} ${"long ".repeat(100)}` }); })();
    const s = setup([rec("a")]);
    s.clock.now = T0 + 15 * DAY;
    await s.drive.tick();
    s.clock.now += DAY - 1;
    await s.drive.tick();
    expect(s.sent).toHaveLength(1);
    expect(namedIn(s.sent[0]!.text)).toHaveLength(DRIVE_TEXT_STALE);
    expect(s.sent[0]!.text).toContain(`; +${200 - DRIVE_TEXT_STALE} more. `);
    expect(s.sent[0]!.text.length).toBeLessThan(2000);
  });

  test("25 untouched rows with nothing else open: ten a day until each was named once, over a restart, then silence", async () => {
    const ids = untouched(25);
    const sent: string[] = [];
    // A new host each day; within a day it is asked every hour.
    for (let day = 0; day < 5; day++) {
      const s = setup([rec("a")]);
      for (let hour = 0; hour < 24; hour++) {
        s.clock.now = T0 + (15 + day) * DAY + hour * 60 * MIN;
        await s.drive.tick();
      }
      sent.push(...s.sent.map((x) => x.text));
    }
    expect(sent.map(namedIn)).toEqual([ids.slice(0, 10), ids.slice(10, 20), ids.slice(20)]);
    expect(sent.map((t) => /; \+(\d+) more\./.exec(t)?.[1])).toEqual(["15", "5", undefined]);
  });

  test("with other wakes on the same day each carries the next ten; a failed one marks nobody", async () => {
    const open = addTask("a", { title: "Open one" });
    const ids = untouched(25);
    const start = T0 + 15 * DAY;
    db.run("UPDATE tasks SET updated_at = ? WHERE id = ?", [start - DAY, open]);
    const wake = async (i: number, o: { sendFails?: boolean } = {}) => {
      const s = setup([rec("a")], o);
      s.clock.now = start + i * 90 * MIN;
      ownerSaid(db, "a", s.clock.now - DRIVE_IDLE_MIN * MIN); // his word keeps Drive going
      await s.drive.tick();
      return s.sent.map((x) => namedIn(x.text.split("Not touched")[1] ?? ""));
    };
    expect(await wake(0)).toEqual([ids.slice(0, 10)]);
    expect(await wake(1, { sendFails: true })).toEqual([]);
    expect(await wake(2)).toEqual([ids.slice(10, 20)]);
    expect(await wake(3)).toEqual([ids.slice(20)]);
    expect(await wake(4)).toEqual([[]]);
  });

  test("what the owner put aside himself is never in the bundle, nor a step under it; a manager's hold is", async () => {
    const hold = (id: number, by: string) => db.run("INSERT INTO task_holds (task_id, until, from_status, by, at) VALUES (?, NULL, 'todo', ?, ?)", [id, by, T0]);
    const kept = addTask("a", { status: "backlog" });
    db.run("UPDATE tasks SET source = 'owner', kind = 'request' WHERE id = ?", [kept]);
    hold(kept, "owner:loopback");
    step(kept, "todo");
    const own = addTask("a", { status: "backlog" });
    hold(own, "owner:loopback");
    const parked = addTask("a", { status: "backlog", title: "Parked by the manager" });
    hold(parked, "manager:a");
    const s = setup([rec("a")]);
    s.clock.now = T0 + 15 * DAY;
    await s.drive.tick();
    expect(s.sent[0]!.text).toContain(`1 task has been lying still. Not touched for 14 days: T-${parked} "Parked by the manager". Decide`);
  });

  test("the owner's stop also holds the untouched bundle", async () => {
    addTask("a", { status: "backlog" });
    const s = setup([rec("a", { ownerStopHeld: true })]);
    s.clock.now = T0 + 15 * DAY;
    await s.drive.tick();
    expect(s.sent).toHaveLength(0);
  });

  /** An owner request of the manager, and what stands under it. */
  const request = (status: string, o: { assignee?: string; parentId?: number; title?: string } = {}) => {
    const id = addTask("a", { status, assignee: o.assignee, title: o.title });
    db.run("UPDATE tasks SET source = 'owner', kind = 'request', parent_id = ? WHERE id = ?", [o.parentId ?? null, id]);
    return id;
  };
  const ask = (taskId: number) => addQuestion(db, { managerId: "a", project: "p", taskId, text: "Which?", recommend: null, options: [], askedAt: T0, source: "tool" }).id;
  const ids = () => drivableTasks(db, "a").map((t) => [t.id, t.finished ?? false]);

  test("a finished request is the manager's to check and close: the wake says how", async () => {
    const id = request("review", { title: "Tidy  the page" });
    step(id, "done");
    const s = setup([rec("a")]);
    await s.drive.tick();
    expect(s.sent[0]!.text).toContain(`Finished but not closed: T-${id} "Tidy the page". Check the result yourself, then close it with tasks_close (evidence and one-sentence result). `
      + `Only if nobody but the owner can judge it: owner_question with task ${id}.`);
    expect(s.sent[0]!.text).not.toContain("Next:");
  });

  test("a finished request that waits on the owner, runs, has an open step or is closed is not counted", () => {
    step(request("review"), "todo", "owner");
    ask(request("review"));
    const askedStep = request("review");
    ask(step(askedStep, "done"));
    step(request("review"), "in_progress", "coder");
    const running = request("review");
    upsertRun(db, { managerId: "a", runKey: "r1", taskId: running, agentId: "r1", name: null, role: "coder", model: null, wstatus: "running", link: "explicit", rid: null, startedAt: T0, evidence: null, commits: [] });
    request("review", { assignee: "owner" });
    request("done");
    request("cancelled");
    // The open step of one of them is work of its own; the request is not counted.
    expect(ids().filter(([, finished]) => finished)).toEqual([]);
  });

  test("a request whose open steps are all in review is finished: the wake names them and says to close them first", async () => {
    const id = request("review", { title: "Tidy the page" });
    const sub = step(id, "review");
    expect(drivableTasks(db, "a")).toMatchObject([{ id, finished: true, steps: [sub] }]);
    const s = setup([rec("a")]);
    await s.drive.tick();
    expect(s.sent[0]!.text).toContain(`T-${id} "Tidy the page" (steps in review: T-${sub}). Close its steps in review first. Check the result`);
  });

  test("a step in review beside one still to do, or parked on the owner, leaves the request out", () => {
    const mixed = request("review");
    const inReview = step(mixed, "review");
    step(mixed, "todo", "owner");
    step(request("review"), "review", "owner");
    expect(ids().filter(([, finished]) => finished)).toEqual([[inReview, true]]);
  });

  test("a step in review closing between two wakes is progress", () => {
    const id = request("review");
    const first = step(id, "review");
    step(id, "review");
    const before = taskSig(drivableTasks(db, "a"));
    db.run("UPDATE tasks SET status = 'done' WHERE id = ?", [first]);
    expect(taskSig(drivableTasks(db, "a"))).not.toBe(before);
  });

  test("a lone step in review is the manager's to close; with a request in review that has other open work, the steps stand for it", () => {
    const parent = addTask("a", { status: "in_progress" });
    const sub = step(parent, "review");
    expect(ids()).toEqual([[parent, false], [sub, true]]);
    const asked = request("review");
    const inReview = step(asked, "review");
    step(asked, "in_progress");
    expect(ids().map(([id]) => id)).toContain(inReview);
    expect(ids().map(([id]) => id)).not.toContain(asked);
  });

  test("an open owner question on a task or its request leaves it out until it is answered or closed", () => {
    const own = addTask("a", { status: "in_progress" });
    const parent = addTask("a", { status: "todo" });
    const child = step(parent, "in_progress");
    const q = ask(own);
    const onParent = ask(parent);
    expect(ids()).toEqual([]);
    answerQuestion(db, q, "blue", "owner:loopback", T0);
    closeQuestion(db, onParent, "host", "done", T0);
    expect(ids().map(([id]) => id).sort()).toEqual([own, parent, child].sort());
  });

  test("holds after an owner cut, wakes a suspended reaped manager, skips job managers", async () => {
    addTask("a"); addTask("b"); addTask("c");
    const cut = setup([rec("a", { ownerStopHeld: true })]);
    await cut.drive.tick();
    expect(cut.sent).toHaveLength(0);
    const ownerStop = setup([rec("a", { status: "suspended", pid: null, exit: { code: 0, signal: null, at: "x", reason: "reaped", cut: { by: "owner" } } })]);
    await ownerStop.drive.tick();
    expect(ownerStop.sent).toHaveLength(0);
    const both = setup([rec("b", { status: "suspended", pid: null, exit: { code: 0, signal: null, at: "x", reason: "reaped" } }), rec("c", { unattended: true })]);
    await both.drive.tick();
    expect(both.sent.map((x) => x.id)).toEqual(["b"]);
  });

  test("never wakes Central, even with open tasks, idle or suspended (T-854)", async () => {
    addTask("c"); addTask("s"); addTask("p");
    const s = setup([rec("c", { central: true }), rec("s", { central: true, status: "suspended", pid: null, exit: { code: 0, signal: null, at: "x", reason: "reaped" } }), rec("p")]);
    await s.drive.tick();
    expect(s.sent.map((x) => x.id)).toEqual(["p"]);
    expect(s.drive.waitingOn("c")).toBeNull();
  });

  test("no progress: the gap doubles and Drive stops after 3 wakes; a task change starts it again", async () => {
    addTask("a");
    const s = setup([rec("a")]);
    const gaps: number[] = [];
    for (let i = 0; i < DRIVE_MAX_NO_PROGRESS + 1; i++) {
      await s.drive.tick();
      const due = s.drive.waitingOn("a");
      if (due && due.kind === "timer") gaps.push((Date.parse(due.due) - s.clock.now) / MIN);
      s.clock.now += 80 * MIN;
    }
    expect(s.sent).toHaveLength(DRIVE_MAX_NO_PROGRESS);
    expect(gaps).toEqual([20, 40, 80]);
    s.clock.now += 24 * 60 * MIN;
    await s.drive.tick();
    expect(s.sent).toHaveLength(DRIVE_MAX_NO_PROGRESS);
    addTask("a", { title: "new one" });
    await s.drive.tick();
    expect(s.sent).toHaveLength(DRIVE_MAX_NO_PROGRESS + 1);
  });

  test("a budget pause, drive:false, autopilot off, workers running and a failed turn all skip it", async () => {
    addTask("a");
    for (const o of [{ paused: true }, { driveOn: false }, { on: false }, { busy: true }]) {
      const s = setup([rec("a")], o);
      await s.drive.tick();
      expect(s.sent).toHaveLength(0);
    }
    const failed = setup([rec("a", { lastTurnOk: false })]);
    await failed.drive.tick();
    expect(failed.sent).toHaveLength(0);
  });

  test("a failed send is logged, uses a slot and retries only after the base gap", async () => {
    addTask("a");
    const s = setup([rec("a")], { sendFails: true });
    await s.drive.tick();
    expect(s.logs.some((l) => l.includes("drive wake failed: spawn failed"))).toBe(true);
    expect(s.records).toEqual([]);
    expect(s.drive.waitingOn("a")).toMatchObject({ kind: "timer", label: "Drive's next nudge" });
  });

  test("waitingOn reports the next nudge as a timer, then nothing once it is due or after dispose", async () => {
    addTask("a");
    const s = setup([rec("a")]);
    expect(s.drive.waitingOn("a")).toBeNull();
    await s.drive.tick();
    const w = s.drive.waitingOn("a");
    expect(w).toEqual({ kind: "timer", due: new Date(s.clock.now + DRIVE_GAP_MIN * MIN).toISOString(), label: "Drive's next nudge" });
    s.clock.now += DRIVE_GAP_MIN * MIN;
    expect(s.drive.waitingOn("a")).toBeNull();
    s.drive.dispose();
    await s.drive.tick();
    expect(s.sent).toHaveLength(1);
  });

  test("no tasks database: tick does nothing", async () => {
    const drive = new DriveWake({ registry: {} as ManagerRegistry, db: null, log: () => undefined, resumer: { wake: async () => true } });
    await drive.tick();
    expect(drive.waitingOn("a")).toBeNull();
  });
});
