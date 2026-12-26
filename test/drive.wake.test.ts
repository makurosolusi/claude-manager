import type { Database } from "bun:sqlite";
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { drivableTasks, DriveWake } from "../src/host/drive.wake.ts";
import { addQuestion, answerQuestion, closeQuestion } from "../src/tasks/questions.store.ts";
import { upsertRun } from "../src/tasks/tasks.store.ts";
import { DRIVE_GAP_MIN, DRIVE_IDLE_MIN, DRIVE_MAX_NO_PROGRESS, taskSig } from "../src/host/drive.rules.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import type { ManagerRegistry } from "../src/host/manager.registry.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";

// Drive over a fake registry and a real tasks.db in a temp dir; the clock is injected and tick() is called by hand.

const MIN = 60_000;
const T0 = Date.parse("2026-12-18T08:00:00.000Z"); // test-only clock
const root = mkdtempSync(join(tmpdir(), "drive-wake-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let db: Database;
let n = 0;
beforeEach(() => { db = openTasksDb(join(root, `t${n++}`, "tasks.db")); });

const addTask = (managerId: string, o: { status?: string; assignee?: string | null; title?: string } = {}) =>
  db.query<{ id: number }, [string, string, string, string | null]>(
    "INSERT INTO tasks (project, cwd, manager_id, scope, title, status, source, assignee_name, created_at, updated_at) VALUES ('p','/p',?,'p',?,?,'manager',?,1,1) RETURNING id",
  ).get(managerId, o.title ?? "do it", o.status ?? "todo", o.assignee ?? null)!.id;

function rec(id: string, o: Partial<ManagerRecord> = {}): ManagerRecord {
  return {
    id, cwd: resolve(`/tmp/proj-${id}`), projectKey: "k", brainKey: "k", agent: "manager", mode: "chat", pinned: true, status: "waiting", transcriptPath: null,
    createdAt: new Date(T0).toISOString(), lastEventAt: new Date(T0).toISOString(), pid: 1, exit: null, restarts: [], lastTurnOk: true, ...o,
  };
}

function setup(managers: ManagerRecord[], o: { on?: boolean; driveOn?: boolean; paused?: boolean; busy?: boolean; sendFails?: boolean } = {}) {
  const sent: { id: string; text: string; from: string }[] = [];
  const records: { kind: string; detail: string }[] = [];
  const logs: string[] = [];
  const clock = { now: T0 + DRIVE_IDLE_MIN * MIN };
  const registry = {
    list: () => managers.map((m) => ({ ...m })),
    send: async (id: string, text: string, _uuid: string, from: string) => {
      if (o.sendFails) throw new Error("spawn failed");
      sent.push({ id, text, from });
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

  test("a reminder or any other turn moves lastEventAt, so Drive does not double-wake", async () => {
    addTask("a");
    const m = rec("a");
    const s = setup([m]);
    m.lastEventAt = new Date(T0 + DRIVE_IDLE_MIN * MIN - 1000).toISOString(); // a turn just ended
    await s.drive.tick();
    expect(s.sent).toHaveLength(0);
  });

  test("never wakes for tasks that are owner-assigned, in review or blocked", async () => {
    addTask("a", { assignee: "owner" });
    addTask("a", { status: "review" });
    addTask("a", { status: "blocked" });
    const s = setup([rec("a")]);
    await s.drive.tick();
    expect(s.sent).toHaveLength(0);
  });

  /** An owner request of the manager, and what stands under it. */
  const request = (status: string, o: { assignee?: string; parentId?: number; title?: string } = {}) => {
    const id = addTask("a", { status, assignee: o.assignee, title: o.title });
    db.run("UPDATE tasks SET source = 'owner', kind = 'request', parent_id = ? WHERE id = ?", [o.parentId ?? null, id]);
    return id;
  };
  const step = (parentId: number, status: string, assignee: string | null = null) => {
    const id = addTask("a", { status, assignee });
    db.run("UPDATE tasks SET parent_id = ? WHERE id = ?", [parentId, id]);
    return id;
  };
  const ask = (taskId: number) => addQuestion(db, { managerId: "a", project: "p", taskId, text: "Which?", recommend: null, options: [], askedAt: T0, source: "tool" }).id;
  const ids = () => drivableTasks(db, "a").map((t) => [t.id, t.finished ?? false]);

  test("a finished request is the manager's to check and close: the wake says how", async () => {
    const id = request("review", { title: "Tidy  the page" });
    step(id, "done");
    const s = setup([rec("a")]);
    await s.drive.tick();
    expect(s.sent[0]!.text).toContain(`Finished but not closed: T-${id} Tidy the page. Check the result yourself, then close it with tasks_close (evidence and one-sentence result). `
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
    expect(s.sent[0]!.text).toContain(`T-${id} Tidy the page (steps in review: T-${sub}). Close its steps in review first. Check the result`);
  });

  test("a step in review beside one still to do, or parked on the owner, leaves the request out", () => {
    const mixed = request("review");
    step(mixed, "review");
    step(mixed, "todo", "owner");
    step(request("review"), "review", "owner");
    expect(ids().filter(([, finished]) => finished)).toEqual([]);
  });

  test("a step in review closing between two wakes is progress", () => {
    const id = request("review");
    const first = step(id, "review");
    step(id, "review");
    const before = taskSig(drivableTasks(db, "a"));
    db.run("UPDATE tasks SET status = 'done' WHERE id = ?", [first]);
    expect(taskSig(drivableTasks(db, "a"))).not.toBe(before);
  });

  test("a step in review is not a request and is not counted", () => {
    const parent = addTask("a", { status: "in_progress" });
    const sub = step(parent, "review");
    db.run("UPDATE tasks SET source = 'owner', kind = 'request' WHERE id = ?", [sub]);
    expect(ids()).toEqual([[parent, false]]);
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
