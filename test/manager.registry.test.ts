import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { MANAGERS_DEFAULTS, type ManagersSettings } from "../src/config/config.managers.ts";
import { Approvals, type Approval } from "../src/host/approvals.ts";
import type { UiEvent } from "../src/host/chat.events.ts";
import { ChatProcess, type ChatTimeouts } from "../src/host/chat.process.ts";
import { readOwned } from "../src/host/host.owned.ts";
import type { HostEvent, HostState, ManagerRecord } from "../src/host/host.types.ts";
import { WriterLocks } from "../src/host/host.writer.ts";
import { ManagerRegistry, mcpConfigPath, STOPPED_MESSAGE, type ExitInfo } from "../src/host/manager.registry.ts";
import type { PolicySnapshot } from "../src/policy/policy.types.ts";
import { snapshotFor } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

const FAKE = join(import.meta.dir, "fixtures", "fake-claude.ts");
const T0 = Date.parse("2026-11-28T10:00:00Z"); // test-only
const MIN = 60_000;
const regs: ManagerRegistry[] = [];
afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
});
const home = useTempHome();

interface Opts {
  fixture?: string; settings?: Partial<ManagersSettings>; snapshot?: PolicySnapshot | null; state?: HostState; find?: (id: string) => string | null;
  /** Replaces the child command (a stand-in process). */
  childCmd?: string[];
  restoreDelayMs?: number;
  save?: (s: HostState) => void;
  timeouts?: Partial<ChatTimeouts>;
}

function setup(o: Opts = {}) {
  const env: Record<string, string> = { PATH: process.env.PATH ?? "", FAKE_CLAUDE_FIXTURE: o.fixture ?? "multi-turn" };
  const events: HostEvent[] = [];
  const order: string[] = [];
  const cmds: string[][] = [];
  const children: ChatProcess[] = [];
  const clock = { t: T0 };
  const approvals = new Approvals({ timeoutMin: 0, audit: () => null });
  const reg = new ManagerRegistry({
    claudeBin: ["bun", FAKE], approvals, env, onEvent: (e) => events.push(e), now: () => new Date(clock.t),
    settings: { ...MANAGERS_DEFAULTS, ...o.settings }, loadSnapshot: () => o.snapshot ?? null, save: o.save ?? (() => undefined),
    state: o.state, log: () => undefined, findTranscript: o.find ?? (() => null),
    restore: async (id) => {
      order.push(`restore ${id}`);
      if (o.restoreDelayMs) await Bun.sleep(o.restoreDelayMs);
    },
    timeouts: { sigintAfterMs: 2000, sigtermAfterMs: 1000, sigkillAfterMs: 1000, interruptAckMs: 500, ...o.timeouts },
    spawn: (cmd, opts) => {
      order.push("spawn");
      cmds.push(cmd);
      const child = ChatProcess.spawn(o.childCmd ?? cmd, opts);
      children.push(child);
      return child;
    },
  });
  regs.push(reg);
  const until = async <T>(get: () => T | undefined, what: string, ms = 5000): Promise<T> => {
    for (const deadline = Date.now() + ms; ; await Bun.sleep(10)) {
      const v = get();
      if (v !== undefined) return v;
      if (Date.now() > deadline) throw new Error(`no ${what} within ${ms} ms`);
    }
  };
  const evs = () => events.flatMap((e) => (e.type === "ev" ? [e.ev as UiEvent] : []));
  const turnEnd = (uuid?: string) =>
    until(() => evs().find((e) => e.type === "turn_end" && (!uuid || e.userMessageUuid === uuid)), `turn_end ${uuid ?? ""}`);
  const approval = () => until(() => events.find((e) => e.type === "approval")?.approval as Approval | undefined, "approval");
  /** True once every child spawned so far has exited. */
  const allExited = () => within(Promise.all(children.map((c) => c.exited)), 5000);
  return { reg, env, events, order, cmds, children, clock, approvals, until, evs, turnEnd, approval, allExited };
}

const within = async (p: Promise<unknown>, ms: number) => (await Promise.race([p.then(() => true), Bun.sleep(ms).then(() => false)]));

/** A fresh project dir (realpath, so sleep-mode matching sees the same path). */
function project(name = "proj"): string {
  const dir = join(home.home, name);
  mkdirSync(dir, { recursive: true });
  return realpathSync(dir);
}

const one = (reg: ManagerRegistry, id: string) => reg.list().find((m) => m.id === id)!;

describe("start and send", () => {
  test("one child carries several turns; the record is pinned and host-owned", async () => {
    const s = setup();
    const m = await s.reg.start({ cwd: project(), prompt: "the codeword is PELICAN" });
    expect(m.pinned).toBe(true);
    expect(s.cmds[0]).toContain("--session-id");
    expect(s.cmds[0]).toContain(m.id);
    expect(Object.keys(readOwned())).toEqual([m.id]);
    await s.turnEnd();
    await s.reg.send(m.id, "what is the codeword?", "u-2");
    await s.turnEnd("u-2");
    expect(s.cmds).toHaveLength(1);
    expect(s.evs().some((e) => e.type === "message" && e.text === "PELICAN")).toBe(true);
    expect(one(s.reg, m.id).status).toBe("waiting");
    expect(s.reg.status(m.id).workers).toEqual([]); // no Agent call, no workers
    const statuses = s.events.flatMap((e) => (e.type === "status" ? [e.status] : []));
    expect(statuses).toContain("working");
  });

  test("the transcript path is recorded once Claude Code has written the session", async () => {
    const found = join(home.home, "session.jsonl"); // test-only
    const s = setup({ find: () => found });
    const m = await s.reg.start({ cwd: project(), prompt: "hi" });
    await s.turnEnd();
    expect(one(s.reg, m.id).transcriptPath).toBe(found);
  });

  test("a transcript that is not on disk yet leaves the path null", async () => {
    const s = setup();
    const m = await s.reg.start({ cwd: project(), prompt: "hi" });
    await s.turnEnd();
    expect(one(s.reg, m.id).transcriptPath).toBeNull();
  });

  test("a relative or missing cwd is a 400", async () => {
    const s = setup();
    await expect(s.reg.start({ cwd: "relative/dir" })).rejects.toThrow("absolute path");
    await expect(s.reg.start({ cwd: join(home.home, "nope") })).rejects.toThrow("existing directory");
  });

  test("the cap is a 409 naming the oldest idle manager", async () => {
    const s = setup({ settings: { hostMaxManagers: 2 } });
    const a = await s.reg.start({ cwd: project("a") });
    s.clock.t += MIN;
    await s.reg.start({ cwd: project("b") });
    const err = await s.reg.start({ cwd: project("c") }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CliError);
    expect((err as CliError).reason).toBe("conflict");
    expect((err as CliError).message).toBe(`manager cap reached (2). Stop or suspend one: ${a.id}`);
  });

  test("a pinned project continues; separate starts an unpinned one; pin moves", async () => {
    const s = setup();
    const cwd = project();
    const a = await s.reg.start({ cwd });
    expect((await s.reg.start({ cwd })).id).toBe(a.id);
    expect(s.cmds).toHaveLength(1);
    const b = await s.reg.start({ cwd, separate: true });
    expect(b.id).not.toBe(a.id);
    expect(b.pinned).toBe(false);
    s.reg.pin(b.id, true);
    expect(one(s.reg, a.id).pinned).toBe(false);
    expect(one(s.reg, b.id).pinned).toBe(true);
    expect((await s.reg.start({ cwd })).id).toBe(b.id);
  });
});

describe("stop and resume", () => {
  test("stop suspends; the next send restores first, then resumes", async () => {
    const s = setup();
    const m = await s.reg.start({ cwd: project(), prompt: "hi" });
    await s.turnEnd();
    const stopped = await s.reg.stop(m.id);
    expect(stopped.status).toBe("suspended");
    expect(stopped.exit?.reason).toBe("owner");
    expect(stopped.pid).toBeNull();
    await s.reg.send(m.id, "back", "u-3");
    await s.turnEnd("u-3");
    expect(s.order).toEqual(["spawn", `restore ${m.id}`, "spawn"]);
    expect(s.cmds[1]).toContain("--resume");
    expect(s.cmds[1]).toContain(m.id);
  });

  test("resume restores and spawns without a turn; a live manager is left alone", async () => {
    const s = setup();
    const m = await s.reg.start({ cwd: project() });
    await s.reg.resume(m.id);
    expect(s.order).toEqual(["spawn"]);
    await s.reg.stop(m.id);
    expect(one(s.reg, m.id).pid).toBeNull();
    expect((await s.reg.resume(m.id)).pid).toBeNumber();
    expect(s.order).toEqual(["spawn", `restore ${m.id}`, "spawn"]);
  });

  test("the exit hook sees the turn, open calls and the ring; recordExit updates the record and emits status", async () => {
    const s = setup({ fixture: "crash" });
    const infos: ExitInfo[] = [];
    s.reg.onChildExit((_m, _exit, info) => infos.push(info));
    const m = await s.reg.start({ cwd: project(), prompt: "write a long essay" });
    await s.until(() => infos[0], "exit hook");
    expect(infos[0]).toMatchObject({ turnOpen: true, pendingApprovals: 0 });
    expect(infos[0]!.ring.snapshot().some((e) => e.type === "meta")).toBe(true);
    const exit = { code: 1, signal: null, at: new Date(T0).toISOString(), reason: "crash-loop" as const };
    expect(s.reg.recordExit(m.id, { exit, restarts: ["x"], status: "exited" })).toMatchObject({ exit, restarts: ["x"], status: "exited" });
    expect(s.events.at(-1)).toMatchObject({ type: "status", managerId: m.id, status: "exited" });
  });

  test("forget removes the record, its pin and its owned.json entry", async () => {
    const s = setup();
    const m = await s.reg.start({ cwd: project() });
    await s.reg.forget(m.id);
    expect(s.reg.list()).toEqual([]);
    expect(readOwned()).toEqual({});
    expect(() => s.reg.status(m.id)).toThrow("not found");
  });

  test("records from a previous run load as suspended, keeping their old status for recovery", () => {
    // saved before v0.6.1: no brainKey, which boot fills in from projectKey
    const rec = { id: "old-1", cwd: "/x", projectKey: "-x", agent: "manager", mode: "chat", pinned: true, transcriptPath: null,
      createdAt: new Date(T0).toISOString(), lastEventAt: null, pid: 999, exit: null, restarts: [], status: "working" } as unknown as ManagerRecord;
    const s = setup({ state: { version: 1, managers: [rec], pins: { "-x": "old-1", "-gone": "missing" } } });
    expect(one(s.reg, "old-1")).toMatchObject({ status: "suspended", pid: null, pinned: true, brainKey: "-x" });
    expect(s.reg.bootStatus.get("old-1")).toBe("working");
    expect(readOwned()).toEqual({ "old-1": process.pid });
  });
});

describe("permissions", () => {
  test("allow reaches the child", async () => {
    const s = setup({ fixture: "permission-allow" });
    const m = await s.reg.start({ cwd: project(), prompt: "run git status" });
    const a = await s.approval();
    expect(one(s.reg, m.id).status).toBe("needs_you");
    expect(s.reg.status(m.id).approvals.map((x) => x.id)).toEqual([a.id]);
    s.approvals.answer(a.id, "loopback", "allow");
    await s.turnEnd(); // the fake exits 2 instead when the answer isn't allow
    expect(s.events.some((e) => e.type === "resolved" && e.approvalId === a.id && e.decision === "allow")).toBe(true);
    expect(one(s.reg, m.id).status).toBe("waiting");
  });

  test("deny reaches the child", async () => {
    const s = setup({ fixture: "permission-deny" });
    await s.reg.start({ cwd: project(), prompt: "run git status" });
    s.approvals.answer((await s.approval()).id, "loopback", "deny", { message: "no" });
    await s.turnEnd();
  });

  test("away denies at once without asking the owner", async () => {
    const cwd = project();
    const until = new Date(T0 + 8 * 60 * MIN).toISOString();
    const snapshot = { version: 1, matrix: {}, testCommands: [], ownerOnly: [], owned: {}, escalate: false,
      sleep: { since: new Date(T0).toISOString(), until, projectDir: cwd, maxContinues: 5, mainRow: {} as never } } as PolicySnapshot;
    const s = setup({ fixture: "permission-deny", snapshot });
    await s.reg.start({ cwd, prompt: "run git status" });
    await s.turnEnd();
    expect(s.events.some((e) => e.type === "approval")).toBe(false);
    expect(s.events.find((e) => e.type === "resolved")).toMatchObject({ decision: "away", by: "away" });
  });

  test("a chat-mode worker's prompt is evaluated against its own row (its agent type), not `unknown`", async () => {
    const fixture = join(home.home, "worker-prompt.jsonl");
    const cwd = project();
    writeFileSync(fixture, [
      { __cue: "wait_user" },
      { type: "assistant", parent_tool_use_id: null, message: { id: "msg_a", content: [{ type: "tool_use", id: "toolu_a", name: "Agent", input: { subagent_type: "coder", run_in_background: true, description: "d", prompt: "p" } }] } },
      { type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_a", content: "async_launched agentId: ag1", is_error: false }] } },
      { type: "control_request", request_id: "p1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "curl example.test" }, agent_id: "ag1", tool_use_id: "toolu_b" } },
      { __cue: "wait_control_response", request_id: "p1", expect: "deny" },
      { type: "result", subtype: "success", is_error: false, user_message_uuid: "{{USER_UUID}}" },
    ].map((l) => JSON.stringify(l)).join("\n"));
    const base = snapshotFor("balanced");
    // Only the `coder` row asks on shell; the `unknown` row's default would go to the owner instead of a host deny.
    const snapshot: PolicySnapshot = {
      ...base, escalate: false, delegate: { enabled: true, caps: ["shell"] }, matrix: { ...base.matrix, coder: { ...base.matrix.unknown!, shell: "ask" } },
    };
    const s = setup({ fixture, snapshot });
    await s.reg.start({ cwd, prompt: "go" });
    await s.turnEnd(); // the fake exits 2 unless the host denied
    expect(s.events.some((e) => e.type === "approval")).toBe(false);
    expect(s.events.find((e) => e.type === "resolved")).toMatchObject({ decision: "deny", by: "host" });
  });

  test("approvals still pending when the child exits are denied", async () => {
    const s = setup({ fixture: "permission-allow" });
    const m = await s.reg.start({ cwd: project(), prompt: "run git status" });
    const a = await s.approval();
    await s.reg.stop(m.id);
    expect(s.approvals.get(a.id)).toMatchObject({ status: "denied", message: STOPPED_MESSAGE });
    expect(one(s.reg, m.id).status).toBe("suspended");
  });
});

describe("reap", () => {
  test("only after the idle window, and only when quiet", async () => {
    const s = setup();
    const m = await s.reg.start({ cwd: project(), prompt: "hi" });
    await s.turnEnd();
    expect(await s.reg.reapTick(new Date(s.clock.t + 5 * MIN))).toEqual([]);
    expect(await s.reg.reapTick(new Date(s.clock.t + 31 * MIN))).toEqual([m.id]);
    expect(one(s.reg, m.id)).toMatchObject({ status: "suspended", exit: { reason: "reaped" } });
  });

  test("never with an Agent call still open", async () => {
    const fixture = join(home.home, "agent.jsonl");
    writeFileSync(fixture, [
      { __cue: "wait_user" },
      { type: "command_lifecycle", command_uuid: "{{USER_UUID}}", state: "started" },
      { type: "assistant", parent_tool_use_id: null, message: { id: "msg_a", content: [{ type: "tool_use", id: "toolu_a", name: "Agent", input: {} }] } },
      { type: "result", subtype: "success", is_error: false, user_message_uuid: "{{USER_UUID}}" },
    ].map((l) => JSON.stringify(l)).join("\n"));
    const s = setup({ fixture });
    await s.reg.start({ cwd: project(), prompt: "delegate" });
    await s.turnEnd();
    expect(await s.reg.reapTick(new Date(s.clock.t + 120 * MIN))).toEqual([]);
  });
});

describe("races, limits and shutdown", () => {
  test("stopAll finishes with a child that ignores SIGTERM: it is SIGKILLed", async () => {
    const stubborn = "process.on('SIGINT', () => {}); process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);";
    const s = setup({ childCmd: ["bun", "-e", stubborn], timeouts: { sigintAfterMs: 100, sigtermAfterMs: 100, sigkillAfterMs: 100 } });
    const m = await s.reg.start({ cwd: project() });
    await Bun.sleep(300); // let bun install its handlers
    await s.reg.stopAll();
    expect(await s.children[0]!.exited).toMatchObject({ signal: "SIGKILL", reason: "stopped" });
    expect(one(s.reg, m.id)).toMatchObject({ status: "suspended", pid: null });
    await expect(s.reg.send(m.id, "late", "u-late")).rejects.toThrow("host is shutting down");
    expect(s.children).toHaveLength(1);
  }, 15_000);

  test("a launch with an oversize prompt is a 400 and leaves no record or child", async () => {
    const s = setup();
    const err = await s.reg.start({ cwd: project(), prompt: "x".repeat(32 * 1024 + 1) }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(CliError);
    expect((err as CliError).reason).toBe("invalid");
    expect(s.children).toHaveLength(0);
    expect(s.reg.list()).toEqual([]);
  });

  test("forget while a send is queued behind the lock leaves no child", async () => {
    const s = setup({ restoreDelayMs: 100 });
    const m = await s.reg.start({ cwd: project() });
    await s.reg.stop(m.id);
    const sending = s.reg.send(m.id, "hi", "u-1"); // restores (slow) and resumes under the lock
    const forgetting = s.reg.forget(m.id); // queued: stops the child the send spawns
    const late = s.reg.send(m.id, "again", "u-2"); // queued behind the forget: 404, nothing spawned
    await sending;
    await forgetting;
    await expect(late).rejects.toThrow("not found");
    expect(s.children).toHaveLength(2); // the start and the send's resume
    expect(s.reg.list()).toEqual([]);
    expect(await s.allExited()).toBe(true);
    expect(readOwned()).toEqual({});
  });

  test("concurrent starts cannot pass the cap", async () => {
    const s = setup({ settings: { hostMaxManagers: 2 } });
    const got = await Promise.allSettled(["a", "b", "c"].map((p) => s.reg.start({ cwd: project(p) })));
    expect(got.filter((r) => r.status === "fulfilled")).toHaveLength(2);
    expect(got.find((r) => r.status === "rejected")).toMatchObject({ reason: { reason: "conflict" } });
    expect(s.children).toHaveLength(2);
  });

  test("a reap that loses the lock to a send leaves the new turn running", async () => {
    const s = setup();
    const m = await s.reg.start({ cwd: project(), prompt: "the codeword is PELICAN" });
    await s.turnEnd();
    const sending = s.reg.send(m.id, "what is the codeword?", "u-2"); // takes the lock first
    expect(await s.reg.reapTick(new Date(s.clock.t + 31 * MIN))).toEqual([]);
    await sending;
    await s.turnEnd("u-2");
    expect(one(s.reg, m.id).pid).toBeNumber();
  });

  test("the recorded note survives a host restart", () => {
    let saved: HostState | undefined;
    const rec = { id: "n-1", cwd: "/x", projectKey: "-x", brainKey: "-x", agent: "manager", mode: "chat", pinned: false, transcriptPath: null,
      createdAt: new Date(T0).toISOString(), lastEventAt: null, pid: null, exit: null, restarts: [], status: "suspended" } as ManagerRecord;
    const first = setup({ state: { version: 1, managers: [rec], pins: {} }, save: (st) => void (saved = structuredClone(st)) });
    first.reg.recordExit("n-1", { exit: { code: 1, signal: null, at: new Date(T0).toISOString(), reason: "crash" }, note: "check the last step" });
    const second = setup({ state: saved });
    expect(second.reg.status("n-1").manager.note).toBe("check the last step");
  });

  test("a record whose child outlived the previous host gets it killed at boot", async () => {
    const id = "cccccccc-1111-4222-8333-444444444444"; // test-only
    const orphan = Bun.spawn(["bun", "-e", "setInterval(() => {}, 1000)", "claude", "--resume", id], { detached: true, stdout: "ignore" });
    await Bun.sleep(300);
    const rec = { id, cwd: "/x", projectKey: "-x", brainKey: "-x", agent: "manager", mode: "chat", pinned: false, transcriptPath: null,
      createdAt: new Date(T0).toISOString(), lastEventAt: null, pid: orphan.pid, exit: null, restarts: [], status: "waiting" } as ManagerRecord;
    const s = setup({ state: { version: 1, managers: [rec], pins: {} } });
    expect(s.reg.bootOrphans).toEqual([id]);
    await orphan.exited;
    expect(one(s.reg, id)).toMatchObject({ status: "suspended", pid: null });
  });
});

describe("writer lock and MCP config", () => {
  test("acquireWriter serializes per session, FIFO", async () => {
    const locks = new WriterLocks();
    const got: string[] = [];
    const r1 = await locks.acquireWriter("s");
    const p2 = locks.acquireWriter("s").then((r) => (got.push("2"), r));
    const p3 = locks.acquireWriter("s").then((r) => (got.push("3"), r));
    (await locks.acquireWriter("other"))();
    await Bun.sleep(5);
    expect(got).toEqual([]);
    r1();
    (await p2)();
    (await p3)();
    expect(got).toEqual(["2", "3"]);
    expect(locks.isLocked("s")).toBe(false);
  });

  test("the MCP config is 0600 and runs mcp serve for this manager", async () => {
    const s = setup();
    const m = await s.reg.start({ cwd: project() });
    const path = mcpConfigPath(m.id);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(statSync(join(path, "..")).mode & 0o777).toBe(0o700);
    const cm = JSON.parse(readFileSync(path, "utf8")).mcpServers.cm;
    expect(cm.command).toBe(process.execPath);
    expect(cm.args.slice(-4)).toEqual(["mcp", "serve", "--manager", m.id]);
    expect(cm.args.some((a: string) => a.endsWith("cli.ts"))).toBe(true);
    const i = s.cmds[0]!.indexOf("--mcp-config");
    expect(s.cmds[0]![i + 1]).toBe(path);
  });
});
