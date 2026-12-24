import type { Database } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SpendSession } from "../src/budget/budget.sessions.ts";
import { openDb } from "../src/db/db.schema.ts";
import { WorkerRegistry } from "../src/host/workers.registry.ts";
import type { WorkerView } from "../src/host/workers.types.ts";
import type { NeedItem } from "../src/needs/needs.types.ts";
import { addReminder } from "../src/reminders/reminder.store.ts";
import { sidebarPath } from "../src/server/workspace.sidebar.store.ts";
import { AWAY_MS, KEEP_LAST_MS, sinceState } from "../src/since/since.away.ts";
import { CLASH_EVERY_MS, startSince } from "../src/since/since.host.ts";
import type { NowHints, SinceView } from "../src/since/since.types.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { applyStep, endRun, getTask, upsertRun, upsertTask } from "../src/tasks/tasks.store.ts";
import type { TaskStatus } from "../src/tasks/tasks.types.ts";
import { TELEGRAM_DEFAULTS } from "../src/telegram/telegram.config.ts";
import { createNotifier } from "../src/telegram/telegram.notify.ts";
import type { OutItem, TelegramSettings } from "../src/telegram/telegram.types.ts";
import { useTempHome } from "./test.home.ts";

const home = useTempHome();
const MIN = 60_000, HOUR = 60 * MIN;
const NOON = new Date(2026, 11, 23, 12, 0).getTime(); // test-only: noon on this computer's clock
const at = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m).getTime();
const CTX = {} as never;

let db: Database;
let usage: Database;
let clock: number;
/** The sessions of managers: whose spending counts. */
let spenders: SpendSession[];
beforeEach(() => {
  spenders = [];
  db = openTasksDb(join(home.home, "tasks.db"));
  usage = openDb(join(home.home, "data.db"));
  clock = NOON;
});

function rig(o: { settings?: Partial<TelegramSettings>; paired?: boolean } = {}) {
  const r = {
    notes: [] as { id: string; note: string }[], logs: [] as string[], sent: [] as OutItem[], needs: [] as NeedItem[], changed: 0,
    workers: [] as WorkerView[], language: "id" as string | null, quiet: false, asleep: false,
  };
  const notifier = createNotifier({
    // The outbox refuses a second item with the same key, also after a restart.
    push: (i) => !r.sent.some((s) => s.dedupe === i.dedupe) && r.sent.push(i) > 0, issue: () => "n", settings: () => ({ ...TELEGRAM_DEFAULTS, ...o.settings }), afk: () => false,
    watching: () => false, nameOf: (id) => id, inQuiet: () => r.quiet, sleeping: () => r.asleep, now: () => clock,
  });
  // The host's own record of the helpers: it alone gets what their calls change (`publicEvent` drops that for every other listener).
  const registry = new WorkerRegistry({ managerId: "m1", now: () => clock, writeUnsafe: () => {}, transcriptOf: () => null });
  const boot = () => startSince({
    db, usage: () => usage, sessions: () => spenders, isPrivate: (cwd) => cwd.startsWith("/secret"), now: () => clock,
    reg: { list: () => [{ id: "m1", cwd: "/work/app" }, { id: "m2", cwd: "/secret/plan" }], workerList: () => r.workers, workerEdits: () => registry.edits(), recordExit: (id, p) => r.notes.push({ id, note: p.note }) },
    needs: async () => ({ at: clock, count: r.needs.length, items: r.needs, later: 0, partial: [], closed: [] }),
    telegram: () => (o.paired === false ? { state: () => "off", send: () => false } : notifier.morning), language: () => r.language, changed: () => { r.changed++; }, log: (l) => r.logs.push(l),
  });
  let since = boot();
  let seenVerb = since.hear({ "voice.seen": async (_: { input?: boolean }) => ({}) });
  return Object.assign(r, {
    registry,
    tick: () => since.tick(),
    restart: () => { since.dispose(); usage = openDb(join(home.home, "data.db")); since = boot(); seenVerb = since.hear({ "voice.seen": async () => ({}) }); },
    /** A click on some device, or (false) the ping of a page nobody touches. */
    ping: (input = true) => seenVerb["voice.seen"]({ input }),
    get: async () => (await since.handlers["since.get"]!({}, CTX)) as SinceView | null,
    seen: async (from: number) => (await since.handlers["since.seen"]!({ from }, CTX)) as { closed: boolean },
    hints: async (managerId = "m1") => (await since.handlers["since.now"]!({ managerId }, CTX)) as NowHints,
  });
}

function task(title: string, o: { status?: TaskStatus; when?: number; by?: string; cwd?: string; parentId?: number } = {}): number {
  const { task: t } = upsertTask(db, { project: "p", cwd: o.cwd ?? "/work/app", managerId: "m1", title, source: "manager", status: "in_progress", ...(o.parentId ? { parentId: o.parentId } : {}) }, "host", clock - 48 * HOUR);
  if (o.status) move(t.id, o.status, o.when ?? clock, o.by);
  return t.id;
}
const move = (id: number, to: TaskStatus, when: number, by = "host") => applyStep(db, getTask(db, id)!, { status: to, why: null, history: [{ kind: "status", field: "status", old: "in_progress", new: to }] }, by, when);
function spend(usd: number | null, when: number, cwd = "/work/app") {
  const id = crypto.randomUUID();
  spenders.push({ id });
  usage.run("INSERT INTO sessions (id, project_cwd) VALUES (?, ?)", [id, cwd]);
  usage.run("INSERT INTO requests (message_id, session_id, ts, model, input, cache_5m, cache_1h, cache_read, output, thinking, web_search, cost_usd, pricing_version, is_sidechain) VALUES (?, ?, ?, 'm', 1, 0, 0, 0, 1, 0, 0, ?, 'v', 0)", [id, id, new Date(when).toISOString(), usd]);
}
const need = (kind: NeedItem["kind"], when: number, over: Partial<NeedItem> = {}): NeedItem => ({ key: `${kind}:1`, keys: [`${kind}:1`], kind, at: when, managerId: "m1", taskId: null, title: `a ${kind}`, tone: "warning", canSnooze: true, ...over });

/** He was here, went away for `ms`, and is back. */
async function away(r: ReturnType<typeof rig>, ms: number, meanwhile: () => void = () => {}) {
  await r.ping();
  clock += ms / 2;
  meanwhile();
  clock += ms - ms / 2;
}

describe("Since you left", () => {
  test("29 minutes are no absence, 30 are; the card names what finished, what is stuck and what it cost", async () => {
    const r = rig();
    const from = clock;
    await away(r, AWAY_MS - MIN, () => { task("Build the menu", { status: "done" }); task("Deploy", { status: "blocked" }); spend(4.2, clock); });
    expect(await r.get()).toBeNull();
    clock += MIN;
    await r.ping();
    expect(await r.get()).toEqual({
      span: { from, to: clock }, finished: { count: 1, items: [{ taskId: 1, title: "Build the menu", project: "app" }] }, stuck: { count: 1, items: [{ taskId: 2, title: "Deploy", project: "app" }] },
      newNeeds: 0, cost: { usd: 4.2, about: false, items: [{ project: "app", usd: 4.2 }] },
    });
  });

  test("nothing finished and nothing stuck: no card, also not for money or for what is in Needs you", async () => {
    const r = rig();
    r.needs = [need("question", clock + MIN)];
    await away(r, 2 * HOUR, () => spend(3, clock));
    await r.ping();
    expect(await r.get()).toBeNull();
  });

  test("one absence for a phone and a desktop: the same span on both, seen on both once seen on one, also after a restart", async () => {
    const r = rig();
    const from = clock;
    await away(r, HOUR, () => task("A", { status: "done" }));
    await r.ping(); // the phone
    const back = clock;
    clock += 5 * MIN;
    await r.ping(); // the desktop, a little later
    expect((await r.get())!.span).toEqual({ from, to: back });
    expect(await r.seen(from)).toEqual({ closed: true });
    expect(r.changed).toBe(1);
    const kept = { span: { from, to: back }, finished: { count: 1 }, newNeeds: 0, seen: true };
    expect(await r.get()).toMatchObject(kept);
    expect(await r.seen(from)).toEqual({ closed: false });
    r.restart();
    expect(await r.get()).toMatchObject(kept);
  });

  test("an open page nobody touches is not him, and shows him the card as soon as he walks up", async () => {
    const r = rig();
    const from = clock;
    await away(r, HOUR, () => { task("A", { status: "done" }); });
    await r.ping(false);
    expect((await r.get())!.span).toEqual({ from, to: clock });
    clock += MIN;
    expect(await r.seen(from)).toEqual({ closed: true }); // seen before any click: he is here
    clock += MIN;
    expect(await r.get()).toMatchObject({ span: { from }, seen: true });
  });

  test("a restart of the host keeps the absence, and he was last here before it", async () => {
    const r = rig();
    const from = clock;
    await r.ping();
    r.restart();
    task("A", { status: "done", when: clock + MIN });
    clock += HOUR;
    r.restart();
    await r.ping();
    r.restart();
    expect((await r.get())!.span).toEqual({ from, to: clock });
  });

  test("an absence without news never replaces the kept one; the next with news does", async () => {
    const r = rig();
    const from = clock;
    r.needs = [need("question", from + MIN)];
    await away(r, HOUR, () => task("A", { status: "done" }));
    await r.ping();
    const to = clock;
    expect(await r.get()).toMatchObject({ newNeeds: 1 });
    await r.seen(from);
    await away(r, HOUR); // nothing happens: under way, then open
    expect(await r.get()).toMatchObject({ span: { from, to }, newNeeds: 0, seen: true });
    await r.ping();
    const empty = clock;
    expect(await r.seen(to)).toEqual({ closed: true });
    expect(await r.get()).toMatchObject({ span: { from, to }, seen: true });
    await away(r, HOUR, () => task("B", { status: "done" }));
    await r.ping();
    const next = (await r.get())!;
    expect(next.span).toEqual({ from: empty, to: clock });
    expect(next.seen).toBeUndefined();
  });

  test("the kept one goes after 7 days", async () => {
    const r = rig();
    const from = clock;
    await away(r, HOUR, () => task("A", { status: "done" }));
    await r.ping();
    await r.seen(from);
    const back = clock;
    clock = back + KEEP_LAST_MS - 1;
    expect(await r.get()).toMatchObject({ seen: true });
    clock += 1;
    expect(await r.get()).toBeNull();
  });

  test("one he left unseen within half a day is still new when he stays away longer", async () => {
    const r = rig();
    const from = clock;
    await away(r, HOUR, () => task("A", { status: "done" }));
    await r.ping();
    clock += 13 * HOUR;
    const v = (await r.get())!;
    expect(v.span).toEqual({ from, to: clock });
    expect(v.seen).toBeUndefined();
  });

  test("a mark kept by an older version has no last absence, and still works", async () => {
    sinceState(db).set("mark", JSON.stringify({ here: clock - 2 * HOUR, open: null }));
    task("A", { status: "done", when: clock - HOUR });
    const r = rig();
    const from = clock - 2 * HOUR;
    expect(await r.get()).toMatchObject({ span: { from }, finished: { count: 1 } });
    expect(await r.seen(from)).toEqual({ closed: true });
    expect(await r.get()).toMatchObject({ span: { from }, seen: true });
  });

  test("an absence nobody looked at is added to the next one, and is kept as seen after half a day", async () => {
    const r = rig();
    const from = clock;
    await away(r, HOUR, () => task("A", { status: "done" }));
    await r.ping();
    await away(r, HOUR, () => task("B", { status: "done" }));
    await r.ping();
    expect(await r.get()).toMatchObject({ span: { from, to: clock }, finished: { count: 2 } });
    const to = clock;
    for (let i = 0; i < 13 * 6; i++) { clock += 10 * MIN; await r.ping(); }
    expect(await r.get()).toMatchObject({ span: { from, to }, finished: { count: 2 }, seen: true });
  });

  test("before the first mark, the newest look at a chat in the sidebar says when he was here", async () => {
    mkdirSync(join(sidebarPath(), ".."), { recursive: true });
    writeFileSync(sidebarPath(), JSON.stringify({ v: 1, seen: { a: new Date(clock - 3 * HOUR).toISOString(), b: new Date(clock - 2 * HOUR).toISOString(), c: "" } }));
    task("A", { status: "done", when: clock - HOUR });
    const r = rig();
    expect((await r.get())!.span.from).toBe(clock - 2 * HOUR);
  });

  test("a step of a finished request is not counted again; his own moves, ticked plan files and what moved on are no news", async () => {
    const r = rig();
    await away(r, HOUR, () => {
      const parent = task("The request", { status: "done" });
      task("Its step", { status: "done", parentId: parent });
      task("Closed by him", { status: "done", by: "owner:loopback" });
      task("A plan's box", { status: "done", by: "docs" });
      move(task("Done, then open again", { status: "done", when: clock }), "in_progress", clock + 1);
    });
    await r.ping();
    expect((await r.get())!.finished.items.map((i) => i.title)).toEqual(["The request"]);
  });

  test("a failed helper makes its task stuck, unless somebody took it up again", async () => {
    const r = rig();
    const run = (taskId: number, key: string, started: number, ended?: number) => {
      upsertRun(db, { managerId: "m1", runKey: key, taskId, agentId: null, name: null, role: "coder", model: null, wstatus: "failed", link: "explicit", rid: null, startedAt: started } as never);
      if (ended) endRun(db, "m1", key, { outcome: "failed", endedAt: ended, tokens: null });
    };
    await away(r, HOUR, () => {
      run(task("Broke"), "r1", clock - MIN, clock);
      const again = task("Tried again");
      run(again, "r2", clock - MIN, clock);
      run(again, "r3", clock + 1);
    });
    await r.ping();
    const v = await r.get();
    expect(v!.stuck.items.map((i) => i.title)).toEqual(["Broke"]);
  });

  test("private projects never appear: not by name, not in a count, not in the cost; secrets in a title are masked", async () => {
    const r = rig();
    r.needs = [need("question", clock + MIN), need("question", clock + MIN, { managerId: "m2" }), need("question", clock - MIN)];
    await away(r, HOUR, () => {
      task("Use key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789", { status: "done" });
      task("The secret plan", { status: "done", cwd: "/secret/plan" });
      task("The secret trouble", { status: "blocked", cwd: "/secret/plan" });
      spend(1, clock); spend(50, clock, "/secret/plan"); spend(null, clock);
    });
    await r.ping();
    const v = (await r.get())!;
    expect(v).toMatchObject({ finished: { count: 1 }, stuck: { count: 0 }, newNeeds: 1, cost: { usd: 1, about: true } });
    expect(JSON.stringify(v)).not.toMatch(/secret|abcdefghijkl/);
  });
});

describe("the morning summary", () => {
  const night = () => { task("Menu baru", { status: "done", when: at(23, 2) }); };
  const go = async (r: ReturnType<typeof rig>, when: number) => { clock = when; await r.tick(); return r.sent.length; };

  test("from 07:30, once a day, also after a restart, and again the next day", async () => {
    const r = rig();
    night();
    expect(await go(r, at(23, 7, 29))).toBe(0);
    expect(await go(r, at(23, 7, 30))).toBe(1);
    expect(await go(r, at(23, 7, 31))).toBe(1);
    r.restart();
    expect(await go(r, at(23, 9))).toBe(1);
    task("Esok", { status: "done", when: at(24, 1) });
    expect(await go(r, at(24, 8))).toBe(2);
    expect(r.sent.map((s) => s.dedupe)).toEqual(["morning:2026-12-23", "morning:2026-12-24"]);
  });

  test("in his language: finished, stuck, waiting, the cost and today's plan; nobody's name and no private project", async () => {
    const r = rig();
    night();
    task("Rahasia", { status: "done", when: at(23, 2), cwd: "/secret/plan" });
    task("Unggah berkas", { status: "blocked", when: at(23, 3) });
    spend(4.2, at(23, 2));
    r.needs = [need("question", at(22, 20), { title: "Warna apa?" }), need("friend", at(22, 21), { managerId: null, title: "Budi asks for work" })];
    clock = at(22, 12);
    await addReminder({ text: "Telepon bank", due: new Date(at(23, 14)).toISOString(), scope: "global" }, "owner", new Date(clock));
    await addReminder({ text: "Lusa", due: new Date(at(25, 14)).toISOString(), scope: "global" }, "owner", new Date(clock));
    await go(r, at(23, 7, 30));
    expect(r.sent[0]).toMatchObject({ kind: "summary", urgent: false });
    expect(r.sent[0]!.text).toBe([
      "Selamat pagi. Sejak kemarin 18:00:", "• 1 selesai: Menu baru", "• 1 macet atau gagal: Unggah berkas", "• 2 menunggu Anda: Warna apa? dan 1 lagi", "• Biaya: $4,20", "Hari ini: 14:00 Telepon bank",
    ].join("\n"));
  });

  test("a day with nothing to say stays silent, also when something small ends later that morning", async () => {
    const r = rig();
    spend(2, at(23, 2));
    expect(await go(r, at(23, 7, 30))).toBe(0);
    task("Kecil", { status: "done", when: at(23, 8) });
    expect(await go(r, at(23, 9))).toBe(0);
  });

  test("quiet hours and sleep mode hold it; after the morning it is not sent any more", async () => {
    const r = rig();
    night();
    r.quiet = true;
    expect(await go(r, at(23, 7, 30))).toBe(0);
    r.quiet = false; r.asleep = true;
    expect(await go(r, at(23, 8))).toBe(0);
    r.asleep = false;
    expect(await go(r, at(23, 8, 30))).toBe(1);
    const late = rig();
    task("Lain", { status: "done", when: at(24, 1) });
    late.asleep = true;
    await go(late, at(24, 8));
    late.asleep = false;
    expect(await go(late, at(24, 12))).toBe(0);
  });

  test("silent while Telegram is not paired, off, or the switch is off", async () => {
    night();
    for (const o of [{ paired: false }, { settings: { morning: false } }, { settings: { enabled: false } }]) expect(await go(rig(o), at(23, 7, 30))).toBe(0);
    expect(await go(rig({ settings: { kinds: ["done"] } }), at(23, 7, 30))).toBe(1); // a list of kinds from before this switch
  });

  test("without a set language it follows his last message, else English", async () => {
    const r = rig();
    r.language = null;
    night();
    await go(r, at(23, 7, 30));
    expect(r.sent[0]!.text).toStartWith("Good morning. Since yesterday 18:00:\n• 1 finished: Menu baru");
  });
});

describe("two helpers on one file", () => {
  const helper = (id: string, over: Partial<WorkerView> = {}): WorkerView => ({ taskId: id, agentId: id, type: "coder", description: "", status: "running", by: null, startedAt: new Date(clock - MIN).toISOString(), lastTool: null, unsafe: false, transcriptPath: null, toolUseId: `call-${id}`, ...over });
  const edit = (r: ReturnType<typeof rig>, id: string, file: string, name = "Edit") => {
    const call = `call-${id}`;
    r.registry.onEvent({ type: "message", msgId: "m", text: "", toolUses: [{ id: call, name: "Agent", input: { subagent_type: "coder", description: id, prompt: id } }] });
    r.registry.onEvent({ type: "task", phase: "started", taskId: id, toolUseId: call } as never);
    r.registry.onEvent({ type: "worker", parentToolUseId: call, kind: "assistant", toolUses: [{ id: "t", name, input: { file_path: file } }] });
  };

  test("both named in the hint, one note for the manager's next turn, gone when one ends", async () => {
    const r = rig();
    r.workers = [helper("a"), helper("b")];
    edit(r, "a", "/work/app/src/a.ts");
    edit(r, "b", "src/a.ts", "Write"); // from the chat's folder
    edit(r, "b", "/work/app/src/b.ts");
    await r.tick();
    expect((await r.hints()).clashes).toEqual([{ file: "src/a.ts", taskIds: ["a", "b"] }]);
    expect(r.notes).toHaveLength(1);
    expect(r.notes[0]!.note).toStartWith("[claude-manager] helper coder (a) and helper coder (b) are both changing src/a.ts now.");
    clock += CLASH_EVERY_MS;
    await r.tick();
    expect(r.notes).toHaveLength(1);
    r.workers = [helper("a"), helper("b", { status: "completed" })];
    expect((await r.hints()).clashes).toEqual([]);
  });

  test("looked for once a minute at most, and an edit of ten minutes ago is over", async () => {
    const r = rig();
    r.workers = [helper("a"), helper("b")];
    await r.tick();
    edit(r, "a", "/work/app/x.ts"); edit(r, "b", "/work/app/x.ts");
    clock += CLASH_EVERY_MS - 1;
    await r.tick();
    expect((await r.hints()).clashes).toEqual([]);
    clock += 1;
    await r.tick();
    expect((await r.hints()).clashes).toHaveLength(1);
    clock += 11 * MIN;
    await r.tick();
    expect((await r.hints()).clashes).toEqual([]);
  });

  test("no clash: separate worktrees, one helper twice, reading, and a helper with the one that started it", async () => {
    const r = rig();
    r.workers = [helper("a"), helper("b"), helper("c", { parentToolUseId: "call-a" })];
    edit(r, "a", "/work/app/.claude/worktrees/one/src/a.ts"); edit(r, "b", "/work/app/.claude/worktrees/two/src/a.ts");
    edit(r, "a", "/work/app/y.ts"); edit(r, "a", "/work/app/y.ts"); edit(r, "b", "/work/app/y.ts", "Read");
    edit(r, "a", "/work/app/z.ts"); edit(r, "c", "/work/app/z.ts");
    await r.tick();
    expect((await r.hints()).clashes).toEqual([]);
    expect(r.notes).toEqual([]);
  });
});

describe("why is it taking long", () => {
  const measured = (role: string, n: number, ms: number) => {
    for (let i = 0; i < n; i++) {
      upsertRun(db, { managerId: "m1", runKey: `${role}${i}`, taskId: task(`${role} ${i}`), agentId: null, name: null, role, model: null, wstatus: "completed", link: "explicit", rid: null, startedAt: clock - HOUR } as never);
      endRun(db, "m1", `${role}${i}`, { outcome: "verified", endedAt: clock - HOUR + ms, tokens: null });
    }
  };
  test("well past the usual time of its role; silent within it, for a paused one, and with too few measured runs", async () => {
    const r = rig();
    measured("coder", 5, 6 * MIN);
    measured("reviewer", 4, 6 * MIN);
    const w = (taskId: string, type: string, ms: number, status: WorkerView["status"] = "running") => ({ taskId, type, status, startedAt: new Date(clock - ms).toISOString() }) as WorkerView;
    r.workers = [w("slow", "coder", 13 * MIN), w("fine", "coder", 11 * MIN), w("paused", "coder", 50 * MIN, "paused"), w("unknown", "reviewer", 50 * MIN)];
    expect((await r.hints()).slow).toEqual([{ taskId: "slow", role: "coder", forMs: 13 * MIN, usualMs: 6 * MIN }]);
    expect(await r.hints("nobody")).toEqual({ clashes: [], slow: [] });
  });
});
