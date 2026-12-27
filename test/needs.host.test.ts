import type { Database } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { WorkView } from "../src/board/work.state.ts";
import { claimSession, updateSession, type StoredSession } from "../src/browser/browser.registry.ts";
import type { HostEvent } from "../src/host/host.types.ts";
import { appendRun } from "../src/jobs/job.ledger.ts";
import { jobsFile } from "../src/jobs/job.store.ts";
import { NEEDS_TICK_MS, snoozeEnd, startNeeds, WORK_COLLECT_MS } from "../src/needs/needs.host.ts";
import type { NeedsVerbs, NeedsView } from "../src/needs/needs.types.ts";
import { openPeersDb } from "../src/peers/peers.db.ts";
import { addQuestion, answerQuestion } from "../src/tasks/questions.store.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import type { FinishAsk } from "../src/tasks/tasks.finish.ts";
import { updateFields, upsertTask } from "../src/tasks/tasks.store.ts";
import { liveCallName } from "../src/web/lib/browser.who.ts";
import { asksWork } from "../src/web/lib/inbox.thread.view.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
const T0 = new Date(2026, 11, 23, 12, 0).getTime(); // test-only: noon on this computer's clock
const BY = "owner:loopback";
const idle: WorkView = { state: "idle", reason: "ready", since: null, workers: 0, asks: 0 };
const CTX = {} as never;

let db: Database;
let clock: number;
beforeEach(() => {
  db = openTasksDb(join(home.home, "tasks.db"));
  clock = T0;
});

function rig(o: { db?: Database | null } = {}) {
  const r = {
    events: [] as HostEvent[], logs: [] as string[], timers: [] as { fn: () => void; ms: number }[], asks: [] as FinishAsk[], complete: true, asksRead: 0,
    managers: [{ id: "m1", sessionId: "s1", callName: "Felix", agent: "manager" }, { id: "m2", agent: "manager" }] as { id: string; sessionId?: string; unattended?: boolean; resumeAt?: string; callName?: string; agent: string }[], states: {} as Record<string, WorkView | undefined>,
  };
  const needs = startNeeds({
    db: o.db === undefined ? db : o.db, managers: () => r.managers, approvals: () => [], state: (id) => (id in r.states ? r.states[id] : idle),
    finish: { asks: () => (r.asksRead++, { items: r.asks, complete: r.complete }), closed: () => [{ batch: "b1", at: 5, tasks: [{ id: 9, title: "old" }] }] },
    emit: (e) => r.events.push(e), log: (l) => r.logs.push(l), now: () => clock, later: (fn, ms) => r.timers.push({ fn, ms }),
  });
  const list = async () => (await needs.handlers["needs.list"]!({}, CTX)) as NeedsView;
  const snooze = (a: Partial<NeedsVerbs["needs.snooze"]["args"]>) => needs.handlers["needs.snooze"]!({ by: BY, ...a } as never, CTX);
  const fire = () => r.timers.splice(0).forEach((t) => t.fn());
  return Object.assign(r, { needs, list, snooze, fire });
}
const ask = (managerId = "m1", taskId: number | null = null) => addQuestion(db, { managerId, project: "p", taskId, text: "Which colour?", recommend: null, options: [], source: "tool", askedAt: clock });
const task = (title: string, at = clock) => upsertTask(db, { project: "p", cwd: "/p", managerId: "m1", title, source: "manager", status: "in_progress" }, "host", at).task;

describe("sources", () => {
  test("questions of live chats, tasks parked on him, failed and paused chats, and the closed batches", async () => {
    const r = rig();
    const q = ask();
    ask("gone");
    const t = task("Send me the logo");
    updateFields(db, t.id, { assigneeName: "owner" }, "manager:m1", clock);
    r.managers.push({ id: "job", agent: "manager", unattended: true });
    r.states = { m1: { ...idle, state: "failed", reason: "crash", since: 7, detail: "crash: boom" }, job: { ...idle, state: "failed", reason: "crash", since: 8 } };
    const v = await r.list();
    expect(v.items.map((i) => i.key).sort()).toEqual([`question:${q.id}`, `task:${t.id}`, "crash:m1:7"].sort());
    expect(v).toMatchObject({ count: 3, partial: [], closed: [{ batch: "b1" }] });
  });

  test("a choice with pictures carries them on its item, and its card's state in `picks` until the answer is on its way", async () => {
    const r = rig();
    ask();
    const q = addQuestion(db, { managerId: "m1", project: "p", taskId: null, text: "Which design?", recommend: null, options: ["Cards", "Table"], pictures: ["/p/a.webp", "/p/b.webp"], source: "tool", askedAt: clock });
    const open = await r.list();
    expect(open.items.find((i) => i.key === `question:${q.id}`)!.pictures).toEqual(["/p/a.webp", "/p/b.webp"]);
    expect(open.picks).toEqual([{ id: q.id, state: "open", answer: null, undoable: false }]);
    answerQuestion(db, q.id, "Table", BY, clock);
    expect((await r.list()).picks).toEqual([{ id: q.id, state: "answered", answer: "Table", undoable: true }]);
    db.run("UPDATE owner_questions SET delivery_uuid = 'u' WHERE id = ?", [q.id]);
    expect((await r.list()).picks).toEqual([{ id: q.id, state: "answered", answer: "Table", undoable: false }]);
  });

  test("a parked task shows once: its question stands for it, and his answer takes it off until the manager parks it on him again", async () => {
    const r = rig();
    const t = task("Choose the logo");
    updateFields(db, t.id, { assigneeName: "owner" }, "manager:m1", clock);
    const q = ask("m1", t.id);
    expect((await r.list()).items.map((i) => i.key)).toEqual([`question:${q.id}`]);
    clock += 1000;
    answerQuestion(db, q.id, "blue", BY, clock);
    expect((await r.list()).items).toEqual([]);
    clock += 1000;
    updateFields(db, t.id, { title: "Choose the other logo" }, "manager:m1", clock);
    expect((await r.list()).items).toEqual([]);
    updateFields(db, t.id, { assigneeName: "owner" }, "manager:m1", clock);
    expect((await r.list()).items.map((i) => i.key)).toEqual([`task:${t.id}`]);
  });

  test("a browser that needs him, by the chat that drives it; not one he holds himself", async () => {
    const make = (callerId: string, o: Partial<StoredSession>) => claimSession(callerId, (id) => ({
      id, owner: { callerId, agent: "coder", task: "t" }, profile: "p", clone: null, streamPort: null, daemonPid: null, createdAt: 1, lastBeat: 1, lastAction: "", url: "x.com/login", control: "agent", attention: "a login page", needsYouAt: 44, headed: false, ...o,
    }) as StoredSession);
    const s = make("s1", {});
    make("s2", { control: "owner" });
    const r = rig();
    expect((await r.list()).items).toEqual([expect.objectContaining({ key: `browser:${s.id}:44`, kind: "browser", managerId: "m1", title: "Felix's browser needs you", detail: "a login page" })]);
    r.managers[0]!.callName = "Rima";
    await r.needs.tick();
    expect((await r.list()).items[0]!.title).toBe("Rima's browser needs you");
    r.managers.splice(0, 1);
    await r.needs.tick();
    expect((await r.list()).items[0]!.title).toBe(`${liveCallName(s, [])}'s browser needs you`);
    updateSession(s.id, (x) => { x.attention = null; });
    await r.needs.tick();
    expect((await r.list()).items).toEqual([]);
  });

  test("without a listed chat the asker has the Browser page's name; the owner's own browser names nobody", async () => {
    const make = (callerId: string, o: Partial<StoredSession>) => claimSession(callerId, (id) => ({
      id, owner: { callerId, agent: "coder", task: "t" }, profile: "p", clone: null, streamPort: null, daemonPid: null, createdAt: 1, lastBeat: 1, lastAction: "", url: "x.com/login", control: "agent", attention: "a login page", needsYouAt: 44, headed: false, ...o,
    }) as StoredSession);
    const held = make("gone", { gate: { key: "", verb: "click", name: "Masuk", at: 50, answer: null } });
    const own = make("", { startedBy: "owner", owner: { callerId: null, agent: "owner", task: "" }, attached: null, needsYouAt: 45, ask: { id: "p1", origin: "http://127.0.0.1:5991", wants: ["camera"], at: 3, computer: "mac" } });
    const attached = make("", { startedBy: "owner", owner: { callerId: null, agent: "owner", task: "" }, attached: { callerId: "gone2", agent: "coder" }, needsYouAt: 46 });
    const items = (await rig().list()).items;
    const of = (id: string) => items.find((i) => i.key.startsWith(`browser:${id}:`))!;
    const name = liveCallName(held, [])!;
    expect(name).not.toBe("coder");
    expect(of(held.id)).toMatchObject({ title: `${name}'s browser needs you`, say: { facts: { agent: name } } });
    expect(of(own.id)).toMatchObject({ title: "Your browser needs you", say: { facts: { agent: null } } });
    expect(of(attached.id)).toMatchObject({ title: "Your browser needs you", say: { facts: { agent: null } } });
  });

  test("a held click is one item with its question until he answers; it wins over the agent's own request; a site's question is listed", async () => {
    const make = (callerId: string, o: Partial<StoredSession>) => claimSession(callerId, (id) => ({
      id, owner: { callerId, agent: "coder", task: "t" }, profile: "p", clone: null, streamPort: null, daemonPid: null, createdAt: 1, lastBeat: 1, lastAction: "", url: "x.com/login", control: "agent", attention: null, headed: false, ...o,
    }) as StoredSession);
    const held = { key: "", verb: "click", name: "Masuk", at: 50, answer: null };
    const s = make("s1", { gate: held, attention: "a login page", needsYouAt: 44 });
    const asking = make("s2", { ask: { id: "p1", origin: "http://127.0.0.1:5991", wants: ["camera"], at: 3, computer: "mac" }, attention: "127.0.0.1:5991 wants to use the camera", needsYouAt: 60 });
    const r = rig();
    const items = (await r.list()).items;
    expect(items.map((i) => [i.key, i.detail, i.say?.code]).sort()).toEqual([
      [`browser:${asking.id}:60`, "127.0.0.1:5991 wants to use the camera", "browser-ask"],
      [`browser:${s.id}:50`, "May I click Masuk?", "browser-click"],
    ].sort());
    updateSession(s.id, (x) => { x.gate = { ...held, answer: "no" }; x.attention = null; });
    updateSession(asking.id, (x) => { x.ask = null; x.attention = null; });
    await r.needs.tick();
    expect((await r.list()).items).toEqual([]);
  });

  test("a friend's request says who asks and not one of his words; the rule is the Inbox's", async () => {
    const peers = openPeersDb();
    peers.run("INSERT INTO contacts (device_id, name, sign_pub, box_pub) VALUES ('dev1', 'Budi', 'k', 'k')");
    const review = (id: string, state: string, askText: string | null, expires = clock + 1000) =>
      peers.run("INSERT INTO review (from_device, msg_id, thread_id, target, state, at, expires_at, ask) VALUES ('dev1', ?, 't', 'x', ?, 3, ?, ?)", [id, state, expires, askText]);
    review("asks", "waiting", "delete the secret plan");
    review("late", "waiting", "too late", clock);
    review("room", "waiting", null);
    review("done", "forwarded", "did it");
    peers.close();
    const v = await rig().list();
    expect(v.items).toEqual([expect.objectContaining({ kind: "friend", title: "Budi asks for work", managerId: null, at: 3 })]);
    expect(v.items[0]!.key).toMatch(/^friend:dev1:asks$/);
    expect(JSON.stringify(v)).not.toContain("secret plan");
    for (const [state, askText] of [["waiting", "x"], ["waiting", null], ["direct", "x"]] as const) expect(asksWork({ state, ask: askText })).toBe(state === "waiting" && !!askText);
  });

  test("a job whose last run failed or timed out; not one that went well after, runs again or was resumed", async () => {
    const job = (id: string, lastRunId: string, failStreak: number) => ({ id, type: "agent", agent: `agent-${id}`, project: "/p", brief: "b", status: "active", failStreak, lastRunId, createdBy: "owner" });
    mkdirSync(join(home.app, "jobs"), { recursive: true });
    writeFileSync(jobsFile(), JSON.stringify({ nextId: 9, nextRunId: 9, items: [job("j1", "r1", 1), job("j2", "r2", 2), job("j3", "r3", 1), job("j4", "r1", 0)] }));
    for (const [id, status] of [["r1", "failed"], ["r2", "timeout"], ["r3", "running"]] as const) await appendRun({ id, jobId: "j", n: 1, managerId: "m2", startedAt: new Date(Number(id[1])).toISOString(), status });
    expect((await rig().list()).items.map((i) => [i.key, i.title])).toEqual([["job:j1:r1", "Job failed: agent-j1: b"], ["job:j2:r2", "Job timed out: agent-j2: b"]]);
  });

  test("a failed job says what it does: the start of its brief on one line, without a secret, also one the cut would split", async () => {
    const secret = `ghp_${"a1B2".repeat(9)}`; // test-only
    const job = (id: string, o: object) => ({ id, type: "agent", agent: "coder", project: "/p", status: "active", failStreak: 1, lastRunId: "r1", createdBy: "owner", ...o });
    mkdirSync(join(home.app, "jobs"), { recursive: true });
    writeFileSync(jobsFile(), JSON.stringify({ nextId: 9, nextRunId: 9, items: [
      job("j1", { brief: `Check the shop prices\nand tell me what changed ${"x ".repeat(100)}` }), job("j2", { brief: `${"y".repeat(85)} ${secret}` }), job("j3", { type: "telegram", agent: "", brief: `Good morning ${"z".repeat(17)} ${secret}` }), job("j4", { brief: "" }),
    ] }));
    await appendRun({ id: "r1", jobId: "j", n: 1, managerId: "", startedAt: new Date(1).toISOString(), status: "failed" });
    const titles = (await rig().list()).items.sort((a, b) => a.key.localeCompare(b.key)).map((i) => i.title);
    expect(titles).toHaveLength(4);
    expect(titles[0]).toStartWith("Job failed: coder: Check the shop prices and tell me what changed");
    for (const t of titles) expect(t.length).toBeLessThanOrEqual(120);
    expect(titles.join()).not.toMatch(/ghp_/);
    expect(titles[2]).toStartWith('Job failed: "Good morning');
    expect(titles[3]).toBe("Job failed: coder");
  });

  test("a failed job made from one sentence goes by its title alone", async () => {
    mkdirSync(join(home.app, "jobs"), { recursive: true });
    writeFileSync(jobsFile(), JSON.stringify({ nextId: 2, nextRunId: 2, items: [{ id: "j1", type: "ask", agent: "", project: "", title: "AI news", brief: "every morning find five news about AI", status: "active", failStreak: 1, lastRunId: "r1", createdBy: "owner" }] }));
    await appendRun({ id: "r1", jobId: "j1", n: 1, managerId: "", startedAt: new Date(1).toISOString(), status: "failed" });
    expect((await rig().list()).items.map((i) => i.title)).toEqual(["Job failed: AI news"]);
  });

  test("finished requests are asked once per tick, never per read; one he closed leaves at once", async () => {
    const r = rig();
    const [a, b] = [task("one"), task("two")];
    r.asks = [a, b].map((t) => ({ id: t.id, key: `finished:${t.id}:1`, managerId: "m1", project: "p", title: t.title, moved: 1, why: "unverified" }));
    for (let i = 0; i < 5; i++) await r.list();
    expect(r.asksRead).toBe(1);
    expect((await r.list()).items[0]!.keys).toHaveLength(2);
    db.run("UPDATE tasks SET status = 'done' WHERE id = ?", [a.id]);
    expect((await r.list()).items[0]!.keys).toEqual([`finished:${b.id}:1`]);
    await r.needs.tick();
    expect(r.asksRead).toBe(2);
  });
});

describe("partial", () => {
  test("what cannot be read is named, logged once, and never reads as nothing", async () => {
    mkdirSync(join(home.app, "jobs"), { recursive: true });
    writeFileSync(jobsFile(), "{broken");
    writeFileSync(join(home.app, "policy-requests.json"), "{broken");
    const r = rig();
    r.complete = false;
    r.states = { m1: undefined };
    await r.list();
    await r.needs.tick();
    expect(await r.list()).toMatchObject({ count: 0, partial: ["approval", "crash", "budget", "job", "finished"] });
    expect(r.logs.filter((l) => l.includes("(approval)"))).toHaveLength(1);
    expect(r.logs.filter((l) => l.includes("(job)"))).toHaveLength(1);
  });

  test("without tasks.db the list still answers and says what is missing; a snooze is 503", async () => {
    const r = rig({ db: null });
    expect((await r.list()).partial).toContain("question");
    expect(() => r.snooze({ keys: ["question:1"], until: "tonight" })).toThrow("tasks unavailable");
  });
});

describe("putting off", () => {
  test("tonight is 19:00 and tomorrow 09:00 on this computer's clock; after 19:00 it is the next 19:00", () => {
    const at = (d: number, h: number) => new Date(2026, 11, d, h).getTime();
    expect(snoozeEnd("tonight", T0)).toBe(at(23, 19));
    expect(snoozeEnd("tonight", at(23, 19))).toBe(at(24, 19));
    expect(snoozeEnd("tomorrow", T0)).toBe(at(24, 9));
  });

  test("a question waits until tonight and comes back; ended by hand it is back at once; a new host still knows", async () => {
    const r = rig();
    const key = `question:${ask().id}`;
    expect(await r.snooze({ keys: [key], until: "tonight" })).toEqual({ until: snoozeEnd("tonight", T0) });
    expect(await rig().list()).toMatchObject({ count: 0, later: 1 });
    clock = snoozeEnd("tonight", T0);
    expect(await r.list()).toMatchObject({ count: 1, later: 0 });
    clock = T0;
    expect(await r.snooze({ keys: [key], until: null })).toEqual({ until: null });
    expect((await r.list()).count).toBe(1);
  });

  test("only the owner, only known keys, and never an approval or a browser", () => {
    const r = rig();
    for (const by of ["manager:m1", "loopback", "", undefined]) expect(() => r.snooze({ keys: ["question:1"], until: "tonight", by: by as string })).toThrow("only the owner");
    for (const key of ["approval:a", "policy:p", "browser:b:1"]) for (const until of ["tonight", "dismiss"] as const) expect(() => r.snooze({ keys: [key], until })).toThrow("is not possible");
    expect(() => r.snooze({ keys: ["crash:m:1"], until: "tomorrow" })).toThrow("is not possible");
    expect(() => r.snooze({ keys: ["friend:d:m"], until: "dismiss" })).toThrow("is not possible");
    expect(() => r.snooze({ keys: ["constructor"], until: "dismiss" })).toThrow();
    expect(() => r.snooze({ keys: [], until: "tonight" })).toThrow("keys must be");
    expect(() => r.snooze({ keys: ["question:1"], until: "never" as never })).toThrow("until must be");
    expect(db.query("SELECT * FROM needs_snooze").all()).toEqual([]);
  });
});

describe("the work event", () => {
  test("a burst is one event after 250 ms, with the chats and no texts", () => {
    const r = rig();
    r.needs.changed(["m1"]);
    r.needs.changed([]);
    r.needs.changed(["m2", "m1"]);
    expect(r.events).toEqual([]);
    expect(r.timers.map((t) => t.ms)).toEqual([WORK_COLLECT_MS]);
    r.fire();
    expect(r.events).toEqual([{ type: "work", id: expect.any(String), managerIds: ["m1", "m2"] }]);
    r.needs.changed([]);
    r.fire();
    expect(r.events[1]).toMatchObject({ managerIds: [] });
    expect((r.events[0] as { id: string }).id).not.toBe((r.events[1] as { id: string }).id);
  });

  test("the 10 s compare tells what nobody reported, such as a snooze that ended; an unchanged list tells nothing", async () => {
    expect(NEEDS_TICK_MS).toBe(10_000);
    const r = rig();
    const key = `question:${ask().id}`;
    await r.snooze({ keys: [key], until: "tonight" });
    await r.needs.tick();
    r.fire();
    r.events.length = 0;
    clock += NEEDS_TICK_MS;
    await r.needs.tick();
    r.fire();
    expect(r.events).toEqual([]);
    clock = snoozeEnd("tonight", T0);
    await r.needs.tick();
    r.fire();
    expect(r.events).toHaveLength(1);
  });

  test("nothing goes out after the host began to stop", () => {
    const r = rig();
    r.needs.changed(["m1"]);
    r.needs.dispose();
    r.fire();
    r.needs.changed(["m1"]);
    r.fire();
    expect(r.events).toEqual([]);
  });
});
