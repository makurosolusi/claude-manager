import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Database } from "bun:sqlite";
import { MANAGERS_DEFAULTS } from "../src/config/config.managers.ts";
import { Approvals } from "../src/host/approvals.ts";
import { ChatProcess } from "../src/host/chat.process.ts";
import { buildHandlers } from "../src/host/host.dispatch.ts";
import { permissionModeHandlers } from "../src/host/host.model.verbs.ts";
import type { HostState, ManagerRecord } from "../src/host/host.types.ts";
import { ManagerRegistry } from "../src/host/manager.registry.ts";
import { applyEvent } from "../src/host/manager.spawn.ts";
import { peerInjector } from "../src/host/peer.inject.ts";
import { anchorFor, MODE_TASK_GRACE_MS, MODE_TASK_MAX_MS, MODE_TASK_QUIET_MS, requestOver, type ModeTask } from "../src/host/task.mode.ts";
import { capture, fileRows } from "../src/tasks/tasks.inbox.ts";
import { openTasksDb } from "../src/tasks/tasks.db.ts";
import type { TaskStatus } from "../src/tasks/tasks.types.ts";
import { FORWARDED_LABEL, TELEGRAM_LABEL } from "../src/telegram/telegram.label.ts";
import { useTempHome } from "./test.home.ts";

// "Don't ask" for one task (S2): every way back, and that whatever is lost or cut leaves the stricter mode.

// A stand-in claude: takes set_permission_mode (REFUSE: "loose" refuses bypass; "strict" never answers the way back), and starts a turn on
// each user line that ends only on a line with "end".
const CHILD = `
  let mode = process.argv[process.argv.indexOf("--permission-mode") + 1] ?? "default";
  const out = (o) => console.log(JSON.stringify(o));
  for await (const line of console) {
    const m = JSON.parse(line);
    if (m.request?.subtype === "set_permission_mode") {
      const loose = m.request.mode === "bypassPermissions";
      if (loose && process.env.REFUSE === "loose") out({ type: "control_response", response: { subtype: "error", request_id: m.request_id, error: "disabled by settings" } });
      else if (!loose && process.env.REFUSE === "strict") continue;
      else { mode = m.request.mode; out({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: { mode } } }); }
    } else if (m.request?.subtype === "interrupt") {
      out({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: {} } });
      out({ type: "result", subtype: "success", is_error: false });
    }
    if (m.type === "user") {
      out({ type: "system", subtype: "init", cwd: "/p", session_id: process.env.SID, model: "m", tools: [], permissionMode: process.env.INIT || mode, capabilities: ["interrupt_receipt_v1"] });
      if (JSON.stringify(m).includes("end")) out({ type: "result", subtype: "success", is_error: false, user_message_uuid: m.uuid });
    }
  }`;
const after = (cmd: string[], flag: string) => cmd[cmd.indexOf(flag) + 1];
const START = Date.parse("2026-12-23T08:00:00Z");

const home = useTempHome();
const regs: ManagerRegistry[] = [];
const dbs: Database[] = [];
afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
  for (const d of dbs.splice(0)) d.close();
});

function setup(o: { refuse?: "loose" | "strict"; init?: string; own?: ManagerRecord["permissionMode"]; saveFails?: boolean; state?: HostState; settings?: "plan" } = {}) {
  const cwd = join(home.home, "proj");
  mkdirSync(cwd, { recursive: true });
  const rec: ManagerRecord = (o.state?.managers[0] as ManagerRecord) ?? {
    id: crypto.randomUUID(), cwd, projectKey: cwd, brainKey: cwd, agent: "manager", mode: "chat", pinned: false, status: "suspended",
    transcriptPath: null, createdAt: new Date(START).toISOString(), lastEventAt: null, pid: null, exit: null, restarts: [], ...(o.own ? { permissionMode: o.own } : {}),
  };
  const db = openTasksDb(join(home.home, `t-${crypto.randomUUID()}.db`));
  dbs.push(db);
  const cmds: string[][] = [];
  const saved: ManagerRecord[] = [];
  const clock = { now: START };
  const reg = new ManagerRegistry({
    claudeBin: ["bun", "-e", CHILD, "--"], approvals: new Approvals({ timeoutMin: 0, audit: () => null }), now: () => new Date(clock.now),
    env: { PATH: process.env.PATH ?? "", REFUSE: o.refuse ?? "", INIT: o.init ?? "", SID: rec.id }, onEvent: () => undefined, settings: { ...MANAGERS_DEFAULTS },
    loadSnapshot: () => null, save: (s) => { if (o.saveFails && s.managers[0]?.modeTask) throw new Error("disk full"); saved.push(structuredClone(s.managers[0]!)); },
    state: o.state ?? { version: 1, managers: [rec], pins: {} }, log: () => undefined, ...(o.settings ? { settingsMode: () => o.settings } : {}),
    findTranscript: () => "/t.jsonl", restore: async () => {}, // test-only: every session "has" a transcript
    timeouts: { sigintAfterMs: 500, sigtermAfterMs: 500, sigkillAfterMs: 500, setPermissionModeAckMs: o.refuse === "strict" ? 300 : 10_000 },
    spawn: (cmd, opts) => (cmds.push(cmd), ChatProcess.spawn(cmd, opts)),
  });
  regs.push(reg);
  const id = rec.id;
  const verb = permissionModeHandlers(reg, (x) => anchorFor(db, x, reg.workNow(x).working)).permissionMode!;
  const lend = (confirm = true) => verb({ managerId: id, mode: "bypassPermissions", by: "loopback", task: true, ...(confirm ? { confirm } : {}) } as never, {} as never) as Promise<{ manager: ManagerRecord; applied: string }>;
  const pick = (mode: string) => verb({ managerId: id, mode, by: "loopback" } as never, {} as never);
  const now = () => reg.list()[0]!;
  const childMode = () => (reg as unknown as { live: Map<string, { child: ChatProcess }> }).live.get(id)?.child.mode;
  const tick = () => reg.lendTick((x, working) => requestOver(db, x, now().modeTask!, working, clock.now));
  /** His message, filed as a new request (or into one). */
  const asks = (title: string, into?: number): number => {
    const row = capture(db, { managerId: id, project: cwd, cwd, uuid: crypto.randomUUID(), text: title, channel: "web" }, clock.now).id!;
    return fileRows({ db, now: () => clock.now }, { ids: [row], action: into ? "merge" : "task", title, ...(into ? { into } : {}), by: `manager:${id}`, force: true }).task!.id;
  };
  const move = (task: number, status: TaskStatus) => db.run("UPDATE tasks SET status = ? WHERE id = ?", [status, task]);
  const until = async (f: () => boolean) => { for (let i = 0; i < 300 && !f(); i++) await Bun.sleep(20); expect(f()).toBe(true); };
  /** His own message, as the page sends it. */
  const his = (text: string) => reg.send(id, text, crypto.randomUUID(), "owner", [], "owner", { ownerTry: true });
  /** A turn of the app, as a reminder, a job or a friend's request sends it. */
  const app = (text: string) => reg.send(id, text, crypto.randomUUID());
  const idle = () => until(() => !reg.workNow(id).working);
  return { reg, rec, id, db, cwd, cmds, saved, clock, lend, pick, now, childMode, tick, asks, move, until, his, app, idle };
}

describe("giving it", () => {
  test("needs the same yes as \"Don't ask\"; the chat's own mode stays on the record and is on disk before Claude Code is told", async () => {
    const s = setup({ own: "plan" });
    await s.reg.resume(s.id);
    await expect(s.lend(false)).rejects.toMatchObject({ reason: "conflict" });
    expect(s.now().modeTask).toBeUndefined();
    expect(await s.lend()).toMatchObject({ applied: "live", manager: { permissionMode: "plan", modeTask: { back: "plan", on: true } } });
    expect(s.childMode()).toBe("bypassPermissions");
    const first = s.saved.find((r) => r.modeTask)!;
    expect([first.permissionMode, first.modeTask!.on, first.modeTask!.back]).toEqual(["plan", undefined, "plan"]);
    // A new child of the same task starts loose, a mode the CLI switches to meanwhile is not taken for his own pick.
    await s.reg.stop(s.id, "reaped");
    await s.reg.resume(s.id);
    expect(after(s.cmds[1]!, "--permission-mode")).toBe("bypassPermissions");
    applyEvent(s.rec, { agents: new Set() } as never, { type: "mode", permissionMode: "acceptEdits" }, new Date(), { log: () => undefined });
    expect(s.now().permissionMode).toBe("plan");
  });

  test("a mode nothing names is read from Claude Code's settings, never guessed looser", async () => {
    const s = setup({ settings: "plan" });
    await s.reg.resume(s.id);
    expect((await s.lend()).manager.modeTask!.back).toBe("plan");
  });

  test("refused by Claude Code, not savable, or a chat that never asks anyway: nothing changes", async () => {
    const refused = setup({ own: "default", refuse: "loose" });
    await refused.reg.resume(refused.id);
    await expect(refused.lend()).rejects.toThrow("disabled by settings");
    expect([refused.now().modeTask, refused.now().permissionMode, refused.childMode()]).toEqual([undefined, "default", "default"]);

    const full = setup({ own: "default", saveFails: true });
    await expect(full.lend()).rejects.toThrow("could not be saved");
    expect(full.now().modeTask).toBeUndefined();

    const loose = setup({ own: "bypassPermissions" });
    await expect(loose.lend()).rejects.toThrow("already works without asking");
  });

  test("without a task list nothing is lent", async () => {
    const s = setup({ own: "default" });
    const verb = permissionModeHandlers(s.reg).permissionMode!;
    await expect(Promise.resolve(verb({ managerId: s.id, mode: "bypassPermissions", by: "x", confirm: true, task: true } as never, {} as never))).rejects.toThrow("Not changed");
    expect(s.now().permissionMode).toBe("default");
  });
});

describe("going back by itself", () => {
  const cases: [TaskStatus, string][] = [["done", "done"], ["cancelled", "cancelled"], ["review", "check"]];
  test.each(cases)("the request is %s", async (status, why) => {
    const s = setup({ own: "default" });
    await s.reg.resume(s.id);
    await s.lend();
    const t = s.asks("build the export page");
    await s.tick();
    expect(s.now().modeTask).toBeDefined();
    s.move(t, status);
    await s.tick();
    expect(s.now()).toMatchObject({ permissionMode: "default", modeBack: { why, to: "default" } });
    expect([s.now().modeTask, s.childMode()]).toEqual([undefined, "default"]);
  });

  test("another request of his ends it; more words on the same one do not", async () => {
    const s = setup({ own: "default" });
    await s.lend();
    const t = s.asks("build the export page");
    s.asks("and give it a title", t);
    await s.tick();
    expect(s.now().modeTask).toBeDefined();
    s.asks("write the invoice letter");
    await s.tick();
    expect(s.now().modeBack).toMatchObject({ why: "other-task" });
  });

  const say = (s: ReturnType<typeof setup>, text: string) => capture(s.db, { managerId: s.id, project: s.cwd, cwd: s.cwd, uuid: crypto.randomUUID(), text, channel: "web" }, s.clock.now);

  test("his next messages leave it on when filed to the same request, a question or a short yes", async () => {
    const s = setup({ own: "default" });
    await s.his("go");
    await s.lend();
    const t = s.asks("build the export page");
    const more = say(s, "use the blue button there").id!;
    await s.tick();
    fileRows({ db: s.db, now: () => s.clock.now }, { ids: [say(s, "how long will it take").id!], action: "question", by: "m" });
    expect(say(s, "ok lanjut").captured).toBe(false);
    await s.his("use the blue button there");
    s.clock.now += MODE_TASK_GRACE_MS - 1000;
    fileRows({ db: s.db, now: () => s.clock.now }, { ids: [more], action: "merge", into: t, by: "m" });
    s.clock.now += MODE_TASK_GRACE_MS;
    await s.tick();
    expect([s.now().modeTask?.on, s.childMode()]).toEqual([true, "bypassPermissions"]);
    s.move(t, "review");
    await s.tick();
    expect(s.now().modeBack?.why).toBe("check");
  });

  test("a new message not filed after 3 minutes ends it: it may be another request, and nobody could tell for up to 8 hours", async () => {
    const s = setup({ own: "default" });
    await s.his("go");
    await s.lend();
    s.asks("build the export page");
    say(s, "write the invoice letter");
    s.clock.now += MODE_TASK_GRACE_MS - 1000;
    await s.tick();
    expect(s.now().modeTask?.on).toBe(true);
    s.clock.now += 1000;
    await s.tick();
    expect([s.now().modeBack?.why, s.childMode()]).toEqual(["other-task", "default"]);
  });

  test("given in the middle of a request, it is for that one; given between two, for the next", async () => {
    const s = setup({ own: "default" });
    const t = s.asks("build the export page");
    await s.his("go");
    await s.lend();
    expect(s.now().modeTask).toMatchObject({ running: true, task: t });
    s.move(t, "done");
    await s.tick();
    expect(s.now().modeBack).toMatchObject({ why: "done" });

    const idle = setup({ own: "default" });
    const old = idle.asks("an older open request");
    await idle.lend();
    idle.asks("the next thing to build");
    idle.move(old, "done");
    await idle.tick();
    expect(idle.now().modeTask).toBeDefined();
  });

  test("Stop, on the turn or on the chat", async () => {
    const s = setup({ own: "acceptEdits" });
    await s.his("go");
    await s.lend();
    await s.reg.interrupt(s.id, { by: "owner" });
    expect([s.now().modeTask, s.now().modeBack?.why, s.childMode()]).toEqual([undefined, "stopped", "acceptEdits"]);
    await s.lend();
    await s.reg.interrupt(s.id, { by: "send-now", rule: "test" }); // his next message, not a stop
    expect(s.now().modeTask).toBeDefined();
    await s.reg.stop(s.id);
    expect([s.now().modeTask, s.now().modeBack?.why]).toEqual([undefined, "stopped"]);
    await s.reg.resume(s.id);
    expect(after(s.cmds.at(-1)!, "--permission-mode")).toBe("acceptEdits");
  });

  test("30 quiet minutes; work keeps it, an open question does not", async () => {
    const s = setup({ own: "default" });
    await s.his("go");
    await s.lend();
    for (let i = 0; i < 4; i++) { s.clock.now += MODE_TASK_QUIET_MS - 60_000; await s.tick(); }
    expect(s.now().modeTask).toBeDefined();
    await s.his("end");
    await s.until(() => s.reg.workNow(s.id).working === false);
    s.clock.now += MODE_TASK_QUIET_MS - 1000;
    await s.tick();
    expect(s.now().modeTask).toBeDefined();
    s.clock.now += 1000;
    await s.tick();
    expect([s.now().modeBack?.why, s.childMode()]).toEqual(["quiet", "default"]);
  });

  test("8 hours, also in the middle of work", async () => {
    const s = setup({ own: "default" });
    await s.his("go");
    await s.lend();
    for (; s.clock.now < START + MODE_TASK_MAX_MS - 20 * 60_000; s.clock.now += 20 * 60_000) await s.tick();
    expect(s.now().modeTask).toBeDefined();
    s.clock.now = START + MODE_TASK_MAX_MS;
    await s.tick();
    expect([s.now().modeBack?.why, s.childMode()]).toEqual(["time", "default"]);
  });

  test("his own pick of a mode replaces it", async () => {
    const s = setup({ own: "default" });
    await s.reg.resume(s.id);
    await s.lend();
    await s.pick("plan");
    expect([s.now().modeTask, s.now().modeBack, s.now().permissionMode, s.childMode()]).toEqual([undefined, undefined, "plan", "plan"]);
    await s.lend();
    await expect(Promise.resolve(s.pick("bypassPermissions"))).rejects.toThrow("Confirm to use it"); // for good needs its own yes
    expect([s.now().permissionMode, s.childMode()]).toEqual(["plan", "plan"]);
  });

  test("a question instead of a task: over once it is answered", () => {
    const s = setup();
    const m = anchorFor(s.db, s.id, false);
    const row = capture(s.db, { managerId: s.id, project: s.cwd, cwd: s.cwd, uuid: "u1", text: "what does this do", channel: "web" }, START).id!;
    expect(requestOver(s.db, s.id, m, false, START)).toBeNull(); // not filed yet
    fileRows({ db: s.db, now: () => START }, { ids: [row], action: "question", by: "m" });
    expect([requestOver(s.db, s.id, m, true, START), requestOver(s.db, s.id, m, false, START)]).toEqual([null, "question"]);
  });
});

describe("only his own words and what carries them on run in it", () => {
  /** What the stand-in ran each turn in, from its start line. */
  const ranIn = (s: ReturnType<typeof setup>) => s.reg.status(s.id).events.flatMap((e) => (e.type === "meta" && e.permissionMode ? [e.permissionMode] : []));

  test("a friend's request he answered with \"Do it\" runs in the chat's own mode, while it is idle, suspended or working", async () => {
    const inject = (s: ReturnType<typeof setup>) => peerInjector(s.reg, () => false)(s.id, "a friend asks: rebuild the site");
    const idle = setup({ own: "default" });
    await idle.reg.resume(idle.id);
    await idle.lend();
    expect(await inject(idle)).toBe("turn");
    await idle.until(() => ranIn(idle).length === 1);
    expect([ranIn(idle), idle.now().modeTask, idle.now().modeBack?.to]).toEqual([["default"], undefined, "default"]);

    const asleep = setup({ own: "plan" });
    await asleep.lend();
    await inject(asleep);
    expect(after(asleep.cmds[0]!, "--permission-mode")).toBe("plan");

    const busy = setup({ own: "default" });
    await busy.his("go");
    await busy.lend();
    expect(await inject(busy)).toBe("note"); // it waits, and goes ahead of his next message
    expect(busy.now().modeTask?.on).toBe(true);
    await busy.his("end");
    await busy.until(() => ranIn(busy).length === 2);
    expect([ranIn(busy)[1], busy.now().modeTask]).toEqual(["default", undefined]);
  });

  test.each([
    ["an app turn (a job, a reminder, a wake)", (s: ReturnType<typeof setup>) => s.app("start the nightly job")],
    ["words sent by an agent, not by an owner's channel", (s: ReturnType<typeof setup>) => s.reg.send(s.id, "do this", crypto.randomUUID(), "owner")],
    ["a message he forwarded from someone else", (s: ReturnType<typeof setup>) => s.reg.send(s.id, `${FORWARDED_LABEL}\ndo this`, crypto.randomUUID(), "app", [], "owner", { ownerTry: true })],
  ])("%s ends it before the turn, also in the middle of his own", async (_what, send) => {
    const s = setup({ own: "default" });
    await s.his("go");
    await s.lend();
    await send(s);
    await s.until(() => ranIn(s).length === 2);
    expect([ranIn(s)[1], s.childMode(), s.now().modeTask]).toEqual(["default", "default", undefined]);
  });

  test("his Telegram words and the turn that carries his answers keep it", async () => {
    const s = setup({ own: "default" });
    await s.lend();
    await s.reg.send(s.id, `${TELEGRAM_LABEL}\nend`, crypto.randomUUID(), "app", [], "owner", { ownerTry: true });
    await s.idle();
    await s.reg.send(s.id, "[claude-manager] Q-1: his answer is blue. end", crypto.randomUUID(), "app", [], "owner", { same: true });
    await s.until(() => ranIn(s).length === 2);
    expect([ranIn(s), s.now().modeTask?.on]).toEqual([["bypassPermissions", "bypassPermissions"], true]);
  });

  test("a chat replaced by a new one (recover) loses it at once", async () => {
    const s = setup({ own: "default" });
    await s.reg.resume(s.id);
    await s.lend();
    await buildHandlers({ registry: s.reg } as never).recover!({ managerId: s.id, how: "new" }, {} as never);
    expect([s.now().modeTask, s.childMode()]).toEqual([undefined, "default"]);
  });

  test("it is not given while such a turn runs or waits; once that is done it is", async () => {
    const s = setup({ own: "default" });
    await s.app("a friend's work");
    await expect(s.lend()).rejects.toThrow("did not come from you");
    await s.his("end");
    await s.idle();
    await s.lend();
    await s.his("go");
    await s.reg.workerControl(s.id).note("from another device");
    await s.pick("default");
    await expect(s.lend()).rejects.toThrow("did not come from you");
  });

  test("a chat that does not confirm its own mode is stopped before such a turn, and starts strict", async () => {
    const s = setup({ own: "default", refuse: "strict" });
    await s.reg.resume(s.id);
    await s.lend();
    await s.app("a friend's work");
    expect(s.cmds).toHaveLength(2);
    expect(after(s.cmds[1]!, "--permission-mode")).toBe("default");
  });
});

describe("whatever goes wrong ends strict", () => {
  test("a chat that does not confirm the way back is stopped, and starts strict again", async () => {
    const s = setup({ own: "default", refuse: "strict" });
    await s.reg.resume(s.id);
    await s.lend();
    s.clock.now += MODE_TASK_QUIET_MS;
    await s.tick();
    expect([s.childMode(), s.now().modeTask, s.now().modeBack?.why]).toEqual([undefined, undefined, "quiet"]);
    await s.reg.resume(s.id);
    expect(after(s.cmds.at(-1)!, "--permission-mode")).toBe("default");
  });

  test("a child that starts without the lent mode ends it", async () => {
    const s = setup({ own: "default", init: "default" });
    await s.lend();
    await s.his("go");
    await s.until(() => s.now().modeBack?.why === "refused");
    expect(s.now().modeTask).toBeUndefined();
  });

  const task = (o: Partial<ModeTask>): ModeTask => ({ row: 0, running: false, task: null, at: START - 60_000, active: START - 60_000, back: "plan", on: true, ...o });
  const booted = (modeTask: ModeTask) => {
    const cwd = join(home.home, "proj");
    return setup({ state: { version: 1, pins: {}, managers: [{ id: crypto.randomUUID(), cwd, projectKey: cwd, brainKey: cwd, agent: "manager", mode: "chat", pinned: false, status: "working",
      transcriptPath: null, createdAt: "", lastEventAt: null, pid: null, exit: null, restarts: [], permissionMode: "plan", modeTask }] } });
  };

  test("a host restart keeps a running one", async () => {
    const s = booted(task({}));
    await s.tick();
    await s.reg.resume(s.id);
    expect(after(s.cmds[0]!, "--permission-mode")).toBe("bypassPermissions");
  });

  test.each([
    ["the host died between telling Claude Code and writing it down", { on: undefined }, "unclear"],
    ["it died on the way back", { ended: "done" as const }, "done"],
    ["it was down past the limit", { at: START - MODE_TASK_MAX_MS }, "time"],
    ["it was down for longer than the quiet time", { active: START - MODE_TASK_QUIET_MS }, "quiet"],
    ["the clock went back", { at: START + 60_000 }, "unclear"],
    ["the clock went back to after it was given, but before its last work", { at: START - 3_600_000, active: START + 60_000 }, "unclear"],
    ["the message it was for is gone", { row: 7, running: true }, "unclear"],
  ])("%s", async (_what, o, why) => {
    const s = booted(task(o));
    if (why !== "unclear" || !("row" in o)) { // even before the first look at it, a new child starts strict
      await s.reg.resume(s.id);
      expect(after(s.cmds[0]!, "--permission-mode")).toBe("plan");
    }
    await s.tick();
    expect(s.now()).toMatchObject({ permissionMode: "plan", modeBack: { why, to: "plan" } });
    expect(s.now().modeTask).toBeUndefined();
  });

  /** A lent child handed to the next host, whose record is made anew from what is left (state.json lost); `refuse`: it never answers the way back. */
  const adopted = async (over: Partial<ManagerRecord> = {}, refuse?: "strict") => {
    const s = setup({ own: "plan", refuse });
    await s.his("go");
    await s.lend();
    expect((await s.reg.handoffAll()).handedOff).toEqual([s.id]);
    const { modeTask: _lost, permissionMode: _mode, ...rest } = s.now();
    const next = setup({ state: { version: 1, pins: {}, managers: [{ ...rest, ...over }] }, refuse });
    expect(await next.reg.reattachAll()).toMatchObject({ reattached: 1 });
    return next;
  };

  test("a loose child whose loan nobody remembers is put in the chat's own mode, or stopped", async () => {
    const s = await adopted();
    await s.until(() => s.childMode() === "default");
    const stopped = await adopted({}, "strict");
    await stopped.until(() => stopped.childMode() === undefined);
    expect(stopped.now().pid).toBeNull();
  });

  test.each<[string, Partial<ManagerRecord>]>([
    ["the chat's own mode is that one", { permissionMode: "bypassPermissions" }],
    ["its loan is still known", { permissionMode: "plan", modeTask: task({}) }],
  ])("an adopted loose child stays so when %s", async (_what, over) => {
    const s = await adopted(over);
    await Bun.sleep(300);
    expect(s.childMode()).toBe("bypassPermissions");
  });

  test("the live child of a half-given loan is put back", async () => {
    const s = setup({ own: "plan" });
    await s.reg.resume(s.id);
    await s.lend();
    delete s.rec.modeTask!.on; // the crash came before this was written
    await s.tick();
    expect([s.childMode(), s.now().modeBack?.why]).toEqual(["plan", "unclear"]);
  });
});
