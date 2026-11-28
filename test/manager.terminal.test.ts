import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appendTermLine, type TermLine } from "../src/commands/hook.term.ts";
import { MANAGERS_DEFAULTS, type ManagersSettings } from "../src/config/config.managers.ts";
import { loadConfig, type Config } from "../src/config/config.store.ts";
import { Approvals, type Approval } from "../src/host/approvals.ts";
import type { UiEvent } from "../src/host/chat.events.ts";
import { CrashResumer } from "../src/host/crash.resume.ts";
import { policyHandlers } from "../src/host/host.policy.ts";
import type { HandlerContext } from "../src/host/host.socket.ts";
import type { HostEvent, HostState } from "../src/host/host.types.ts";
import { ManagerRegistry, SWITCHING_MODE_MESSAGE } from "../src/host/manager.registry.ts";
import { bracketedPaste } from "../src/host/manager.terminal.ts";
import { PtyProcess } from "../src/host/pty.process.ts";
import { canResume, workersHandlers } from "../src/host/workers.control.ts";
import { workersUnsafePath } from "../src/host/workers.registry.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { applyPolicy } from "../src/policy/policy.apply.ts";
import { applyPreset } from "../src/policy/policy.service.ts";
import { useTempHome } from "./test.home.ts";

// Terminal-mode managers over a real registry: the fake TUI on a PTY, ledger lines written as the hook writes them.

const FAKE_CLAUDE = join(import.meta.dir, "fixtures", "fake-claude.ts");
const FAKE_TUI = join(import.meta.dir, "fixtures", "fake-tui.ts");
const T0 = Date.parse("2026-11-28T10:00:00Z"); // test-only
const MIN = 60_000;
const ctx = { conn: {}, push: () => undefined, onClose: () => undefined } as HandlerContext;
const regs: ManagerRegistry[] = [];
afterEach(async () => {
  await Promise.all(regs.splice(0).map((r) => r.stopAll()));
});
const home = useTempHome();

interface Opts { settings?: Partial<ManagersSettings>; state?: HostState; find?: (id: string) => string | null }

function setup(o: Opts = {}) {
  const events: HostEvent[] = [];
  const ptyCmds: string[][] = [];
  const ptys: PtyProcess[] = [];
  const clock = { t: T0 };
  let out = "";
  let writesBeforeOutput = 0;
  let saved: HostState | null = null;
  const approvals = new Approvals({ timeoutMin: 0, audit: () => null });
  const reg = new ManagerRegistry({
    claudeBin: ["bun", FAKE_CLAUDE], approvals, env: { PATH: process.env.PATH ?? "", FAKE_CLAUDE_FIXTURE: "multi-turn" },
    onEvent: (e) => events.push(e), now: () => new Date(clock.t), settings: { ...MANAGERS_DEFAULTS, ...o.settings }, loadSnapshot: () => null,
    save: (st) => void (saved = structuredClone(st)), state: o.state, log: () => undefined, findTranscript: o.find ?? (() => null),
    ptySpawn: (cmd, opts) => {
      ptyCmds.push(cmd);
      const p = PtyProcess.spawn(["bun", FAKE_TUI], opts);
      let seen = false;
      p.onData((d) => ((seen = true), (out += new TextDecoder().decode(d))));
      const write = p.write.bind(p);
      p.write = (b) => ((writesBeforeOutput += seen ? 0 : 1), write(b));
      ptys.push(p);
      return p;
    },
  });
  regs.push(reg);
  const until = async <T>(get: () => T | undefined | false, what: string, ms = 5000): Promise<T> => {
    for (const deadline = Date.now() + ms; ; await Bun.sleep(10)) {
      const v = get();
      if (v !== undefined && v !== false) return v;
      if (Date.now() > deadline) throw new Error(`no ${what} within ${ms} ms; output ${JSON.stringify(out.slice(-300))}`);
    }
  };
  /** Everything the fake TUI received, decoded from its `IN <hex>` echoes. */
  const typed = () => Buffer.from([...out.matchAll(/IN ([0-9a-f]+)/g)].map((m) => m[1]).join(""), "hex").toString();
  const dir = join(home.home, "proj");
  mkdirSync(dir, { recursive: true });
  /** A chat manager switched to terminal, its TUI painted. */
  const terminal = async () => {
    const m = await reg.start({ cwd: realpathSync(dir) });
    await reg.setMode(m.id, "terminal", "dev1");
    await until(() => out.includes("SIZE"), "first frame");
    return m;
  };
  const ledger = (id: string, ...lines: Omit<TermLine, "ts">[]) => {
    for (const l of lines) appendTermLine(id, { ts: new Date(clock.t).toISOString(), ...l });
    reg.ledgerTick();
  };
  const rec = (id: string) => reg.list().find((m) => m.id === id)!;
  const pending = () => approvals.pending();
  const evs = () => events.flatMap((e) => (e.type === "ev" ? [e.ev as UiEvent] : []));
  return {
    reg, events, ptyCmds, ptys, clock, approvals, until, typed, terminal, ledger, rec, pending, evs, dir,
    saved: () => saved, writesBeforeOutput: () => writesBeforeOutput,
  };
}

describe("terminal children", () => {
  test("spawn: interactive argv with --permission-mode default and the relay, host session env; input held until the first frame", async () => {
    const s = setup();
    const m = await s.reg.start({ cwd: realpathSync(s.dir) });
    const rec = await s.reg.setMode(m.id, "terminal", "dev1");
    expect(rec).toMatchObject({ mode: "terminal", status: "waiting" });
    expect(s.reg.terminal(m.id)!.write("hi", "dev1")).toBe(true); // before the TUI painted
    await s.until(() => s.typed().includes("hi"), "held input");
    expect(s.writesBeforeOutput()).toBe(0);
    const cmd = s.ptyCmds[0]!;
    expect(cmd.slice(0, 6)).toEqual(["bun", FAKE_CLAUDE, "--session-id", m.id, "--agent", "manager"]);
    expect(cmd.slice(6, 8)).toEqual(["--permission-mode", "default"]);
    expect(JSON.parse(cmd[cmd.indexOf("--settings") + 1]!).hooks.PermissionRequest).toHaveLength(1);
    expect(s.rec(m.id).pid).toBe(s.ptys[0]!.pid);
    expect(s.reg.status(m.id).manager.pid).not.toBeNull();
  });

  test("keyboard: one holder; others can't type or resize; a change is a pty.keyboard event", async () => {
    const s = setup();
    const m = await s.terminal();
    const t = s.reg.terminal(m.id)!;
    expect(t.take("dev1", true)).toBe("dev1");
    expect(t.write("x", "dev2")).toBe(false);
    expect(t.resize(80, 20, "dev2")).toBe(false);
    expect(t.take("dev2", false)).toBe("dev1");
    expect(t.take("dev1", false)).toBeNull();
    expect(s.events.filter((e) => e.type === "pty.keyboard").map((e) => (e as { holder: unknown }).holder)).toEqual(["dev1", null]);
    expect(t.snapshot()).toMatchObject({ cols: 120, rows: 40, keyboard: null });
    expect(Buffer.from(t.snapshot().data, "base64").toString()).toContain("SIZE 120 40");
  });

  test("send writes a bracketed paste plus Enter, ESC dropped from the text", async () => {
    const s = setup();
    const m = await s.terminal();
    await s.reg.send(m.id, "hello\nworld\x1b[201~x", crypto.randomUUID());
    await s.until(() => s.typed().includes("\r"), "paste");
    expect(s.typed()).toBe("\x1b[200~hello\nworld[201~x\x1b[201~\r");
    expect(bracketedPaste("a")).toBe("\x1b[200~a\x1b[201~\r");
  });

  test("terminal children count toward the cap", async () => {
    const s = setup({ settings: { hostMaxManagers: 1 } });
    await s.terminal();
    await expect(s.reg.start({ cwd: realpathSync(s.dir), separate: true })).rejects.toMatchObject({ message: expect.stringContaining("manager cap reached") });
  });
});

describe("setMode", () => {
  test("terminal → chat denies pending approvals, stops the TUI and starts a chat child; a suspended one only flips", async () => {
    const s = setup();
    const m = await s.terminal();
    const { approval, wait } = s.reg.relayApproval(m.id, { toolName: "Bash", input: { command: "ls" } });
    expect(s.rec(m.id).status).toBe("needs_you");
    expect(approval.kind).toBe("tool");
    const back = await s.reg.setMode(m.id, "chat", "dev1");
    expect(await wait).toEqual({ behavior: "deny", message: SWITCHING_MODE_MESSAGE });
    expect(back).toMatchObject({ mode: "chat" });
    expect(back.pid).not.toBe(s.ptys[0]!.pid);
    expect(s.reg.terminal(m.id)).toBeNull();
    await s.reg.stop(m.id);
    expect(await s.reg.setMode(m.id, "terminal", "dev1")).toMatchObject({ mode: "terminal", pid: null, status: "suspended" });
    expect(s.ptyCmds).toHaveLength(1);
    await expect(s.reg.setMode(m.id, "tui" as "chat", "dev1")).rejects.toMatchObject({ message: 'mode must be "chat" or "terminal"' });
  });

  test("with a transcript the terminal child resumes the session", async () => {
    const s = setup({ find: () => "/t/session.jsonl" });
    const m = await s.terminal();
    expect(s.ptyCmds[0]!.slice(2, 4)).toEqual(["--resume", m.id]);
  });
});

describe("ledger", () => {
  test("prompt → working, stop → waiting plus a synthetic turn_end", async () => {
    const s = setup();
    const m = await s.terminal();
    s.ledger(m.id, { ev: "prompt" });
    expect(s.rec(m.id).status).toBe("working");
    s.ledger(m.id, { ev: "stop" });
    expect(s.rec(m.id).status).toBe("waiting");
    expect(s.evs().filter((e) => e.type === "turn_end")).toEqual([
      { type: "turn_end", subtype: "success", isError: false, costUsd: 0, durationMs: 0, terminalReason: null, userMessageUuid: null },
    ]);
  });

  test("notify permission_prompt → a terminal approval (needs_you), cleared by keyboard input; it can't be answered", async () => {
    const s = setup();
    const m = await s.terminal();
    s.ledger(m.id, { ev: "prompt" }, { ev: "notify", kind: "permission_prompt" });
    const [a] = s.pending();
    expect(a).toMatchObject({ kind: "terminal", expiresAt: null, input: { message: "Waiting in terminal" } });
    expect(s.rec(m.id).status).toBe("needs_you");
    expect(() => s.approvals.answer(a!.id, "dev1", "allow")).toThrow("answer it there");
    s.ledger(m.id, { ev: "notify", kind: "permission_prompt" }); // one at a time
    expect(s.pending()).toHaveLength(1);
    s.reg.terminal(m.id)!.write("1", "dev1");
    expect(s.approvals.get(a!.id)).toMatchObject({ status: "denied", resolution: "terminal", by: "terminal" });
    await s.until(() => s.rec(m.id).status === "working", "working again");
    s.ledger(m.id, { ev: "notify", kind: "permission_prompt" }, { ev: "stop" }); // a stop clears it too
    expect(s.pending()).toEqual([]);
  });

  test("a relay approval pending suppresses the notify one; resolveTerminal settles it as answered in the terminal", async () => {
    const s = setup();
    const m = await s.terminal();
    const { approval, wait } = s.reg.relayApproval(m.id, { toolName: "AskUserQuestion", input: {}, agentId: "ag1" });
    expect(s.events.find((e) => e.type === "approval")).toMatchObject({ managerId: m.id, approval: { id: approval.id, kind: "question", agentId: "ag1" } });
    s.ledger(m.id, { ev: "notify", kind: "permission_prompt" });
    expect(s.pending().map((a: Approval) => a.id)).toEqual([approval.id]);
    s.reg.resolveTerminal(approval.id);
    expect((await wait).behavior).toBe("deny");
    expect(s.events.at(-2)).toMatchObject({ type: "resolved", approvalId: approval.id, decision: "terminal", by: "terminal" });
    expect(s.rec(m.id).status).toBe("waiting");
  });
});

describe("workers in terminal mode", () => {
  /** A terminal manager with ledger worker ag1 whose SubagentStop transcript holds its brief, and the control verb. */
  async function withWorker(s: ReturnType<typeof setup>) {
    const m = await s.terminal();
    const transcript = join(home.home, "agent-ag1.jsonl");
    writeFileSync(transcript, `${JSON.stringify({ type: "user", message: { content: "build the thing" } })}\n`);
    s.ledger(m.id, { ev: "subagent_start", agent_id: "ag1", agent_type: "coder" });
    const h = workersHandlers({ live: (id) => s.reg.workerControl(id), list: (id) => s.reg.workerList(id), audit: () => null, log: () => undefined });
    const control = (action: "stop" | "resume") => h["workers.control"]({ managerId: m.id, by: "loopback", taskId: "ag1", action }, ctx);
    const stopped = () => s.ledger(m.id, { ev: "subagent_stop", agent_id: "ag1", agent_type: "coder", transcript });
    return { m, control, stopped };
  }

  test("stop drains via the hook: listed in the drain file until the ledger's SubagentStop", async () => {
    const s = setup();
    const w = await withWorker(s);
    expect(s.reg.workerList(w.m.id)).toMatchObject([{ taskId: "ag1", status: "running" }]);
    expect((await w.control("stop")).results).toEqual([{ taskId: "ag1", outcome: "stopping", reason: "via hook" }]);
    expect(JSON.parse(readFileSync(workersUnsafePath(w.m.id), "utf8")).drain).toEqual([{ id: "ag1", why: "stop" }]);
    w.stopped();
    expect(s.reg.workerList(w.m.id)).toMatchObject([{ taskId: "ag1", status: "stopped", by: "owner" }]);
  });

  test("resume in the same TUI process is a SendMessage turn; after a restart of the child, a new Agent", async () => {
    const s = setup();
    const w = await withWorker(s);
    await w.control("stop");
    w.stopped();
    await w.control("resume");
    await s.until(() => s.typed().includes("\r"), "resume turn");
    expect(s.typed()).toContain("Owner: SendMessage to ag1 to continue");
    s.ledger(w.m.id, { ev: "subagent_start", agent_id: "ag1", agent_type: "coder" }); // revived
    await w.control("stop");
    w.stopped();
    await s.reg.stop(w.m.id);
    expect(s.reg.workerList(w.m.id)).toMatchObject([{ taskId: "ag1", status: "stopped", by: "owner" }]); // carried
    await w.control("resume"); // wakes a new TUI (another pid)
    await s.until(() => s.ptys.length === 2 && s.typed().split("\r").length > 2, "second resume turn");
    expect(s.typed().split("\r").at(-2)).toContain("Owner: resume worker coder (ag1). Start a new background Agent");
  });

  test("carried workers survive a host restart (saved at shutdown, imported at boot)", async () => {
    const s = setup();
    const w = await withWorker(s);
    await w.control("stop");
    w.stopped();
    await s.reg.stopAll();
    const next = setup({ state: s.saved()! });
    const [v] = next.reg.workerList(w.m.id);
    expect(v).toMatchObject({ taskId: "ag1", status: "stopped", by: "owner", type: "coder" });
    expect(canResume(v!)).toBe(true);
    expect(next.reg.workerControl(w.m.id).workers.brief("ag1")).toMatchObject({ prompt: "build the thing" });
  });
});

describe("reap and crash", () => {
  test("idle reap only without a keyboard holder, a turn or recent output", async () => {
    const s = setup();
    const m = await s.terminal();
    const t = s.reg.terminal(m.id)!;
    t.take("dev1", true);
    s.clock.t = T0 + (MANAGERS_DEFAULTS.hostIdleSuspendMin + 1) * MIN;
    expect(await s.reg.reapTick()).toEqual([]);
    t.take("dev1", false);
    s.ledger(m.id, { ev: "prompt" });
    s.clock.t += (MANAGERS_DEFAULTS.hostIdleSuspendMin + 1) * MIN;
    expect(await s.reg.reapTick()).toEqual([]); // a turn is open
    s.ledger(m.id, { ev: "stop" });
    s.clock.t += (MANAGERS_DEFAULTS.hostIdleSuspendMin + 1) * MIN;
    expect(await s.reg.reapTick()).toEqual([m.id]);
    expect(s.rec(m.id)).toMatchObject({ status: "suspended", pid: null, exit: { reason: "reaped" } });
  });

  test("a crash mid-turn gets no automatic resume (the owner taps Resume)", async () => {
    const s = setup();
    const timers: unknown[] = [];
    new CrashResumer({
      registry: s.reg, settings: MANAGERS_DEFAULTS, pushHealth: () => undefined, notify: () => undefined, log: () => undefined,
      timers: { set: (fn) => (timers.push(fn), fn), clear: () => undefined },
    });
    const m = await s.terminal();
    expect(s.rec(m.id).pinned).toBe(true);
    s.ledger(m.id, { ev: "prompt" });
    process.kill(s.ptys[0]!.pid, "SIGKILL");
    await s.until(() => s.rec(m.id).pid === null, "exit");
    expect(s.rec(m.id)).toMatchObject({ status: "exited", exit: { reason: "crash" } });
    expect(s.rec(m.id).resumeAt).toBeUndefined();
    expect(timers).toEqual([]);
  });
});

describe("policy answers", () => {
  test("an owner or watcher request gets no manager turn", async () => {
    await install(resolveTarget("user"), await loadConfig());
    await applyPolicy((c: Config) => applyPreset(c, "balanced", "user"));
    const sent: string[] = [];
    const logs: string[] = [];
    const h = policyHandlers({ loadConfig, send: async (id) => void sent.push(id), onEvent: () => undefined, notify: () => undefined, audit: () => null, log: (l) => void logs.push(l) });
    for (const managerId of ["owner", "watcher"]) {
      const r = (await h["policy.request"]!({ managerId, changes: [{ row: "coder", capability: "shell", decision: "allow" }], reason: managerId }, ctx)) as { id: string };
      await h["policy.answer"]!({ id: r.id, decision: "deny", by: "owner" }, ctx);
    }
    expect(sent).toEqual([]);
    expect(logs).toEqual([]);
  });
});
