import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../src/app.paths.ts";
import { chatState, factsOfRow } from "../src/board/work.state.ts";
import { CrashResumer, markHostRestarts } from "../src/host/crash.resume.ts";
import { DriveWake } from "../src/host/drive.wake.ts";
import type { HostState, ManagerRecord } from "../src/host/host.types.ts";
import { SuspendWatch } from "../src/host/suspend.watch.ts";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { managerStatus } from "../src/web/lib/managers.status.ts";
import { noOrderLine } from "../src/commands/hook.context.ts";
import { MESSAGE_TURN_LINE } from "../src/host/drive.rules.ts";
import { READ_DENY } from "../src/host/manager.message.ts";
import { ManagerRegistry } from "../src/host/manager.registry.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import { MESSAGE_DENY,noOrderStands, readMessageLock, writeMessageLock } from "../src/policy/message.lock.ts";
import { TELEGRAM_LABEL } from "../src/telegram/telegram.label.ts";
import { one, projectIn, regs, setup } from "./manager.registry.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Message turns (#294): the host's side, against a stand-in child that logs what it was told and in which order.

afterEach(async () => { await Promise.all(regs.splice(0).map((r) => r.stopAll())); });
const home = useTempHome();
/** A fresh tasks.db with one open row of that manager. */
function openRow(managerId: string) {
  const db = openTasksDb(join(home.home, crypto.randomUUID(), "tasks.db"));
  db.run("INSERT INTO tasks (project, cwd, manager_id, scope, title, status, source, created_at, updated_at) VALUES ('p','/p',?,'p','open task','todo','manager',1,1)", [managerId]);
  return db;
}
const THREAD = "ABCDEFGHJKMNPQRS";
const MSGS = [{ device: "0123456789ABCDEF", id: THREAD }];
const DENY = `flags ${MESSAGE_DENY.length}`, OFF = 'flags {"permissions":null}';

const WOKEN = "<task-notification>\nx\n</task-notification>";
const signed = (id: string) => readFileSync(join(appDir(), "host", "message-turn", `${id}.after`), "utf8");
const read = (id: string, prompt: string) => noOrderLine({ prompt }, { CLAUDE_MANAGER_HOST_SESSION: id }); // as the prompt hook does

async function manager(o: Parameters<typeof setup>[0] = {}, env: Record<string, string> = {}) {
  const s = setup({ bin: join(import.meta.dir, "fixtures", "fake-claude-turns.ts"), ...o });
  const log = join(home.home, `${crypto.randomUUID()}.log`);
  writeFileSync(log, "");
  Object.assign(s.env, { FAKE_LOG: log, CLAUDE_MANAGER_TEST_PID: String(process.pid), ...env });
  const m = await s.reg.start({ cwd: projectIn(home.home) });
  const lines = () => readFileSync(log, "utf8").split("\n").filter(Boolean);
  const seen = (text: string) => s.until(() => (lines().some((l) => l.includes(text)) ? true : undefined), text);
  const message = (text: string, started?: () => void) => s.reg.messageTurn(m.id, { text, thread: THREAD, msgs: MSGS }, started);
  const lock = () => readMessageLock(m.id);
  return { ...s, id: m.id, lines, seen, message, lock };
}

describe("a message turn", () => {
  test("both layers stand before the text, and both are off before the next turn", async () => {
    const s = await manager();
    let atStart: unknown;
    expect(await s.message("hello", () => { atStart = s.lock(); })).toBe("answered");
    expect(atStart).toMatchObject({ thread: THREAD, msgs: MSGS });
    expect(atStart).not.toHaveProperty("readOnly"); // any manager but Central may answer
    expect(s.lock()).toBeNull();
    await s.reg.send(s.id, "now work", "u-1", "owner");
    await s.turnEnd("u-1");
    expect(s.lines()).toEqual([DENY, "user hello", OFF, "user now work"]);
  }, 15_000);

  test("a suspended manager is resumed for it; a busy one says busy and gets nothing", async () => {
    const s = await manager();
    await s.reg.stop(s.id);
    expect(await s.message("while away")).toBe("answered");
    await s.reg.send(s.id, "HOLD on", "u-2", "owner");
    await s.seen("user HOLD on");
    expect(await s.message("too early")).toBe("busy");
    expect(s.lock()).toBeNull();
    expect(s.lines().join()).not.toContain("too early");
  }, 15_000);

  test("the owner's words end it, come next with every tool, and are never joined with it", async () => {
    const s = await manager();
    const run = s.message("HOLD friend");
    await s.seen("user HOLD friend");
    await s.reg.send(s.id, "stop that, do this", "u-3", "owner");
    expect(await run).toBe("cut");
    expect(s.lock()).toBeNull();
    await s.turnEnd("u-3");
    expect(s.lines()).toEqual([DENY, "user HOLD friend", "interrupt", OFF, "user stop that, do this"]);
  }, 15_000);

  describe("while \"Don't ask\" is lent for the owner's task (S2)", () => {
    const LOOSE = "mode bypassPermissions", STRICT = "mode default";
    const lend = (s: Awaited<ReturnType<typeof manager>>) => s.reg.lendMode(s.id, "loopback", true, () => ({ row: 0, running: false, task: null }));
    const record = (s: Awaited<ReturnType<typeof manager>>) => s.reg.list().find((m) => m.id === s.id)!;

    test("the message is answered in the chat's own mode; the owner's work goes on in the lent one", async () => {
      const s = await manager();
      await lend(s);
      expect(await s.message("hello")).toBe("answered");
      expect(record(s).modeTask).toMatchObject({ on: true });
      await s.reg.send(s.id, "now work", "u-9", "owner", [], "owner", { ownerTry: true }); // from his own page: an agent's send would end it
      await s.turnEnd("u-9");
      expect(s.lines()).toEqual([LOOSE, STRICT, DENY, "user hello", OFF, LOOSE, "user now work"]);
    }, 15_000);

    test("a loan that ends while it runs does not come back after it; none is given meanwhile", async () => {
      const s = await manager();
      await lend(s);
      const run = s.message("HOLD friend");
      await s.seen("user HOLD friend");
      await s.reg.lendTick(() => "done");
      await expect(lend(s)).rejects.toThrow("answering a message");
      await s.reg.send(s.id, "next thing", "u-10", "owner");
      expect(await run).toBe("cut");
      await s.turnEnd("u-10");
      expect(record(s).modeTask).toBeUndefined();
      expect(s.lines().filter((l) => l.startsWith("mode")).at(-1)).toBe(STRICT);
      expect(s.lines().filter((l) => l === LOOSE)).toHaveLength(1);
    }, 15_000);
  });

  test("an app turn waits for it instead", async () => {
    const s = await manager();
    const run = s.message("ASK Bash friend");
    await s.reg.send(s.id, "app note", "u-4");
    expect(await run).toBe("answered");
    await s.turnEnd("u-4");
    expect(s.lines()).toEqual([DENY, "user ASK Bash friend", "perm Bash deny", OFF, "user [claude-manager] app note"]);
  }, 15_000);

  test("a pending note stays pending: it rides with the next real turn", async () => {
    const s = await manager();
    s.reg.recordExit(s.id, { exit: null, note: "a note for later" });
    expect(await s.message("hello")).toBe("answered");
    expect(s.lines().join()).not.toContain("a note for later");
    expect(one(s.reg, s.id).note).toBe("a note for later");
  }, 15_000);

  test("the host answers permission questions itself: its three tools yes, all others no, and the owner is not asked", async () => {
    const s = await manager();
    await s.message("ASK mcp__cm__peer_send ASK Write ASK mcp__cm__brain_note ASK AskUserQuestion");
    expect(s.lines().filter((l) => l.startsWith("perm"))).toEqual(["perm mcp__cm__peer_send allow", "perm Write deny", "perm mcp__cm__brain_note deny", "perm AskUserQuestion deny"]);
    expect(s.approvals.pending()).toEqual([]);
    expect(s.events.some((e) => e.type === "approval")).toBe(false);
  }, 15_000);

  test("Central gets the lock that only reads: peer_send is off in the file, the deny rules and the host's own answer (#326)", async () => {
    const s = await manager();
    await s.reg.markCentral(s.id);
    let atStart: unknown;
    expect(await s.message("ASK mcp__cm__central_delegate ASK Agent ASK mcp__cm__peer_send ASK mcp__cm__peer_read ASK mcp__cm__peer_ask_owner", () => { atStart = s.lock(); })).toBe("answered");
    expect(one(s.reg, s.id).central).toBe(true);
    expect(atStart).toMatchObject({ thread: THREAD, readOnly: true });
    expect(READ_DENY.length).not.toBe(MESSAGE_DENY.length);
    expect(s.lines()[0]).toBe(`flags ${READ_DENY.length}`);
    expect(s.lines().filter((l) => l.startsWith("perm"))).toEqual(["perm mcp__cm__central_delegate deny", "perm Agent deny", "perm mcp__cm__peer_send deny", "perm mcp__cm__peer_read allow", "perm mcp__cm__peer_ask_owner allow"]);
  }, 15_000);

  test("a Claude Code that takes no deny rules gets no message turn, and works on", async () => {
    const s = await manager({}, { FAKE_NO_FLAGS: "1" });
    expect(await s.message("hello")).toBe("unable");
    expect(s.lock()).toBeNull();
    expect(s.lines().join()).not.toContain("hello");
    await s.reg.send(s.id, "work", "u-5", "owner");
    await s.turnEnd("u-5");
  }, 15_000);

  test("a terminal manager can't take one", async () => {
    const s = await manager();
    await s.reg.stop(s.id);
    await s.reg.setMode(s.id, "terminal", "owner");
    expect(await s.message("hello")).toBe("unable");
  }, 15_000);
});

describe("no lock is left behind", () => {
  test("a crash in it: failed, no lock, no note, no resume; the next owner turn has all tools", async () => {
    const s = await manager();
    const resumer = new CrashResumer({ registry: s.reg, settings: { crashMaxResumes: 3, crashWindowMin: 10 } as never, pushHealth: () => undefined, notify: () => undefined, log: () => undefined });
    s.reg.pin(s.id, true);
    expect(await s.message("CRASH")).toBe("failed");
    await s.until(() => (one(s.reg, s.id).status === "suspended" ? true : undefined), "suspended");
    expect(s.lock()).toBeNull();
    expect(one(s.reg, s.id)).toMatchObject({ restarts: [] });
    expect(one(s.reg, s.id).note).toBeUndefined();
    expect(one(s.reg, s.id).resumeAt).toBeUndefined();
    await s.reg.send(s.id, "work", "u-6", "owner");
    await s.turnEnd("u-6");
    expect(s.lines().at(-1)).toBe("user work");
    resumer.dispose();
  }, 15_000);

  test("a host that starts and finds no such turn removes it, and does not call it work that was cut", async () => {
    const s = await manager();
    const saved = { version: 1, managers: [{ ...one(s.reg, s.id), status: "working", pid: null }], pins: {} } as unknown as HostState;
    await s.reg.stopAll();
    writeMessageLock(s.id, { turn: "t", thread: THREAD, at: 1, msgs: MSGS });
    const next = setup({ state: saved }).reg as ManagerRegistry;
    expect(s.lock()).toBeNull();
    markHostRestarts(next);
    expect(one(next, s.id).note).toBeUndefined();
  }, 15_000);

  test.skipIf(process.platform === "win32")("a host restart hands the running turn over: still locked there, and the lock goes when it ends", async () => {
    const s = await manager();
    void s.message("HOLD friend");
    await s.seen("user HOLD friend");
    const saved = { version: 1, managers: [{ ...one(s.reg, s.id) }], pins: {} } as unknown as HostState;
    expect((await s.reg.handoffAll()).handedOff).toEqual([s.id]);
    const next = setup({ state: saved });
    await next.reg.reattachAll();
    expect(next.reg.inMessageTurn(s.id)).toBe(true);
    expect(s.lock()).toMatchObject({ thread: THREAD });
    await next.reg.send(s.id, "work", "u-8", "owner");
    await next.turnEnd("u-8");
    expect(s.lock()).toBeNull();
    expect(s.lines()).toEqual([DENY, "user HOLD friend", "interrupt", OFF, "user work"]);
  }, 15_000);

  test("a left-over file goes before any other turn, even an unreadable one", async () => {
    const s = await manager();
    const dir = join(home.app, "host", "message-turn");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${s.id}.json`), "{broken");
    expect(s.lock()).toBe("broken");
    await s.reg.send(s.id, "work", "u-7", "owner");
    expect(existsSync(join(dir, `${s.id}.json`))).toBe(false);
  }, 15_000);
});

test("Drive goes on after a message turn with the same open tasks, and its text says the message is no order", async () => {
  const s = await manager();
  const sent: string[] = [];
  await s.message("hello");
  const m = one(s.reg, s.id);
  expect(m.afterMessage).toBe(true);
  expect(noOrderStands(s.id)).toBe(true);
  const rested = { ...m, status: "waiting" as const, lastEventAt: "2020-01-01T00:00:00Z" };
  const drive = (rec: typeof m) => new DriveWake({
    registry: { list: () => [rec], waitingOn: () => null, status: () => ({ events: [] }), send: async (_: string, t: string) => void sent.push(t) } as never, resumer: { wake: async () => true }, log: () => undefined,
    db: openRow(s.id), autopilot: () => true, driveOn: () => true, record: (async () => undefined) as never,
  });
  await drive(rested).tick();
  expect(sent).toHaveLength(1);
  expect(sent[0]).toContain("a message from another device arrived");
  expect(sent[0]).toContain("open task");
}, 15_000);

test("the no-order sign outlives sends and ends only when a turn with the owner's words is read", async () => {
  const s = await manager();
  expect(noOrderStands(s.id)).toBe(false);
  await s.message("hello");
  await s.reg.send(s.id, "app note", "u-1");
  await s.turnEnd("u-1");
  await s.reg.send(s.id, "from another manager", "u-4", "owner"); // an agent's send: "owner", no ownerTry
  await s.turnEnd("u-4");
  await s.reg.stop(s.id);
  expect(signed(s.id)).toBe("[]");
  expect(read(s.id, "from another manager")).toBe(MESSAGE_TURN_LINE);
  await s.reg.send(s.id, "work", "u-2", "owner", [], "owner", { ownerTry: true });
  await s.turnEnd("u-2");
  expect(noOrderStands(s.id)).toBe(true); // sent is not read
  expect(read(s.id, WOKEN)).toBe(MESSAGE_TURN_LINE);
  expect(read(s.id, "work")).toBe("");
  expect(noOrderStands(s.id)).toBe(false);
  await s.message("again");
  await s.reg.resendTurn(s.id, "u-5"); // a retry of words he wrote before this message
  await s.turnEnd("u-5");
  expect(signed(s.id)).toBe("[]");
  await s.reg.send(s.id, `${TELEGRAM_LABEL}\ngo`, "u-3", "app", [], "owner", { ownerTry: true });
  expect(read(s.id, `${TELEGRAM_LABEL}\ngo`)).toBe("");
}, 15_000);

test("a send that fails or is never written leaves the sign standing", async () => {
  const s = await manager();
  await s.message("hello");
  const reg = s.reg as unknown as { live: Map<string, { child: { send?: () => void } }>; deliverLocked(...a: unknown[]): Promise<void> };
  const { child } = reg.live.get(s.id)!;
  child.send = () => { throw new Error("stdin closed"); };
  await expect(s.reg.send(s.id, "lost", "u-1", "owner", [], "owner", { ownerTry: true })).rejects.toThrow("stdin closed");
  delete child.send;
  expect(read(s.id, WOKEN)).toBe(MESSAGE_TURN_LINE);
  await reg.deliverLocked(s.id, "u-2", "work", "owner", undefined, true, false, () => false);
  expect(read(s.id, WOKEN)).toBe(MESSAGE_TURN_LINE);
}, 15_000);

test("in a terminal the sign stays until his pasted words arrive, also after a refused paste", async () => {
  const s = await manager();
  await s.message("hello");
  await s.reg.setMode(s.id, "terminal", "owner");
  expect(signed(s.id)).toBe("[]");
  const reg = s.reg as unknown as { paste?: () => void };
  reg.paste = () => { throw new Error("refused"); };
  await expect(s.reg.send(s.id, "lost", "u-1", "owner", [], "owner", { ownerTry: true })).rejects.toThrow("refused");
  expect(read(s.id, WOKEN)).toBe(MESSAGE_TURN_LINE);
  delete reg.paste;
  await s.reg.send(s.id, "work", "u-2", "owner", [], "owner", { ownerTry: true });
  expect(read(s.id, "work")).toBe("");
}, 15_000);

test("forgetting a chat keeps its sign for the session it can be continued as", async () => {
  const s = await manager();
  await s.message("hello");
  const state = (s.reg as unknown as { state: HostState }).state;
  state.managers.find((m) => m.id === s.id)!.sessionId = "later-session";
  await s.reg.forget(s.id);
  expect(noOrderStands("later-session")).toBe(true);
  const own = await manager();
  await own.message("hello");
  await own.reg.forget(own.id);
  expect(noOrderStands(own.id)).toBe(true);
}, 15_000);

test("a sign that cannot be written neither fails his send nor loses the note ahead of it", async () => {
  const s = await manager();
  mkdirSync(join(appDir(), "host", "message-turn", `${s.id}.after`, "stuck"), { recursive: true });
  s.reg.recordExit(s.id, { exit: null, note: "[claude-manager] read this first" });
  await s.reg.send(s.id, "work", "u-1", "owner", [], "owner", { ownerTry: true });
  await s.turnEnd("u-1");
  expect(s.lines().join("\n")).toContain("read this first");
}, 15_000);

test("a fork keeps the sign of the conversation it copies", async () => {
  const s = await manager();
  await s.message("hello");
  const rec = one(s.reg, s.id);
  const fork = await s.reg.adopt({ sessionId: rec.sessionId ?? rec.id, cwd: rec.cwd, mode: "fork" });
  expect(noOrderStands(fork.id)).toBe(true);
}, 15_000);

test("a message turn taken over from an older host gets the sign", async () => {
  const s = await manager();
  writeMessageLock(s.id, { turn: "t", thread: THREAD, at: 1, msgs: MSGS });
  const reg = s.reg as unknown as { live: Map<string, unknown>; adoptMessage(rec: ManagerRecord, live: unknown): void };
  reg.adoptMessage(one(s.reg, s.id), reg.live.get(s.id));
  expect(noOrderStands(s.id)).toBe(true);
  await s.until(() => (s.lock() ? undefined : true), "the lock off");
}, 15_000);

describe("a chat a host shutdown put to sleep", () => {
  const facts = (rec: ManagerRecord) => chatState(factsOfRow(rec as ManagerRow));
  const drive = (reg: ManagerRegistry, id: string, sent: string[]) => new DriveWake({
    registry: { list: () => [{ ...one(reg, id), lastEventAt: "2020-01-01T00:00:00Z" }], waitingOn: () => null, status: (x: string) => reg.status(x), send: async (_: string, t: string) => void sent.push(t) } as never,
    resumer: { wake: async () => true }, log: () => undefined, autopilot: () => true, driveOn: () => true, record: (async () => undefined) as never,
    db: openRow(id),
  });

  test("is asleep, not stopped by the owner; one he stopped himself before stays his", async () => {
    const s = await manager();
    await s.reg.send(s.id, "work", "u-20", "owner");
    await s.turnEnd("u-20");
    const his = await s.reg.start({ cwd: projectIn(home.home, "his") });
    await s.reg.stop(his.id);
    await s.reg.stopAll();
    expect(one(s.reg, s.id)).toMatchObject({ status: "suspended", exit: { reason: "host-stop" } });
    expect(facts(one(s.reg, s.id))).toMatchObject({ state: "paused", reason: "asleep" });
    expect(managerStatus(one(s.reg, s.id), Date.now()).reason).not.toContain("by you");
    expect(facts(one(s.reg, his.id))).toMatchObject({ state: "paused", reason: "stopped" });
  }, 15_000);

  test("starts nothing after the restart: no resume, no alert, and Drive holds until the next real turn, also past a message turn", async () => {
    const s = await manager();
    await s.reg.send(s.id, "work", "u-21", "owner");
    await s.turnEnd("u-21");
    s.reg.pin(s.id, true);
    await s.reg.stopAll();
    const next = setup({ bin: join(import.meta.dir, "fixtures", "fake-claude-turns.ts"), state: { version: 1, managers: [one(s.reg, s.id)], pins: {} } as unknown as HostState });
    Object.assign(next.env, s.env);
    markHostRestarts(next.reg);
    const sent: string[] = [], alerts: string[] = [];
    const watch = new SuspendWatch({ list: () => next.reg.list(), openTasks: () => 1, alert: (m) => void alerts.push(m.id), now: () => Date.now() + 86_400_000 });
    expect(watch.tick()).toEqual([]);
    await drive(next.reg, s.id, sent).tick();
    expect([sent, alerts, next.children]).toEqual([[], [], []]);
    expect(one(next.reg, s.id).resumeAt).toBeUndefined();

    expect(await next.reg.messageTurn(s.id, { text: "hello", thread: THREAD, msgs: MSGS })).toBe("answered");
    await drive(next.reg, s.id, sent).tick();
    expect(sent).toEqual([]);
    expect(facts(one(next.reg, s.id))).toMatchObject({ state: "idle", reason: "ready" }); // and it does not say he stopped it
    await next.reg.send(s.id, "go on", "u-22", "owner");
    await next.turnEnd("u-22");
    await drive(next.reg, s.id, sent).tick();
    expect(sent).toHaveLength(1);
  }, 15_000);
});

test("an owner's stop holds Drive past every message turn after it, until his next words", async () => {
  const s = await manager();
  await s.reg.send(s.id, "HOLD work", "u-9", "owner");
  await s.reg.interrupt(s.id, { by: "owner" });
  await s.turnEnd("u-9");
  await s.message("first");
  await s.message("second");
  let sent = 0;
  const tick = () => new DriveWake({
    registry: { list: () => [{ ...one(s.reg, s.id), status: "waiting" as const, lastEventAt: "2020-01-01T00:00:00Z" }], waitingOn: () => null, status: (id: string) => s.reg.status(id), send: async () => void sent++ } as never,
    resumer: { wake: async () => true }, log: () => undefined, autopilot: () => true, driveOn: () => true, record: (async () => undefined) as never,
    db: openRow(s.id),
  }).tick();
  await tick();
  expect(sent).toBe(0);
  await s.reg.stop(s.id); // suspended and woken again by a message: the live ring starts empty
  await s.message("third");
  await tick();
  expect(sent).toBe(0);
  await s.reg.send(s.id, "go on", "u-10", "owner");
  await s.turnEnd("u-10");
  await tick();
  expect(sent).toBe(1);
  await s.reg.stop(s.id); // the owner stops an idle manager, then a message wakes it
  await s.message("fourth");
  await tick();
  expect(sent).toBe(1);
}, 15_000);
