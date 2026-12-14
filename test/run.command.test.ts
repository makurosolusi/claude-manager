import { afterEach, describe, expect, test } from "bun:test";
import { CliError } from "../src/cli.error.ts";
import { loadConfig, saveConfig } from "../src/config/config.store.ts";
import { addDivision, setProjectDefault } from "../src/divisions/divisions.service.ts";
import { runManager } from "../src/commands/run.command.ts";
import { summarize, type RunIO } from "../src/commands/run.session.ts";
import { HostDownError } from "../src/host/host.client.ts";
import { serveHost, type HostHandlers } from "../src/host/host.socket.ts";
import type { HostEvent } from "../src/host/host.types.ts";
import { useTempHome } from "./test.home.ts";

const ID = "aaaaaaaa-0000-4000-8000-000000000001"; // test-only
const DETACHED = `detached; reattach with claude-manager run --attach ${ID}\n`;
const noEnsure = async () => ({ started: false, pid: 1 });

useTempHome();
const stops: Array<() => void> = [];
afterEach(() => stops.splice(0).forEach((s) => s()));

async function until(pred: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!pred() && Date.now() < end) await Bun.sleep(10);
  expect(pred()).toBe(true);
}

/** A host with just the verbs `run` uses; `push` sends an event to the subscriber. */
function fakeHost(opts: { pending?: unknown[]; status?: HostHandlers["status"]; startDelayMs?: number } = {}) {
  const calls: Array<{ verb: string; args: Record<string, any> }> = [];
  let push: (e: HostEvent) => void = () => {};
  let subscribed = false;
  const rec = { id: ID, status: "working", exit: null };
  const rec1 = <V extends string>(verb: V, result: unknown) => (args: unknown) => (calls.push({ verb, args: args as Record<string, any> }), result as never);
  const handlers: HostHandlers = {
    ping: () => ({ pid: 1, startedAt: "t", uptimeMs: 0, managers: 1, version: "x" }),
    start: async (args) => (await Bun.sleep(opts.startDelayMs ?? 0), rec1("start", rec)(args)),
    send: rec1("send", { accepted: true }),
    interrupt: rec1("interrupt", { accepted: true }),
    "approval.answer": rec1("approval.answer", {}),
    status: (a, c) => (calls.push({ verb: "status", args: a }), opts.status ? opts.status(a, c) : ({ manager: rec, events: [], openCalls: [], approvals: opts.pending ?? [] } as never)),
    subscribe: (_a, ctx) => ((push = ctx.push), (subscribed = true), { subscribed: true }),
  };
  const server = serveHost({ handlers, log: () => {} });
  stops.push(() => server.stop());
  return { calls, push: (e: HostEvent) => push(e), ready: () => subscribed, verbs: () => calls.map((c) => c.verb) };
}

function fakeIO(o: { tty?: boolean; canAsk?: boolean; answers?: string[]; eof?: boolean } = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const asked: string[] = [];
  const h = { sigint: () => {}, line: (_l: string) => {}, end: () => {} };
  const io: RunIO = {
    tty: o.tty ?? true,
    canAsk: o.canAsk ?? true,
    out: (t) => void out.push(t),
    err: (t) => void err.push(t),
    ask: async (q) => (asked.push(q), o.answers?.shift() ?? ""),
    onLine(fn, onEnd) {
      h.line = fn;
      h.end = onEnd;
      if (o.eof) onEnd();
    },
    onSigint: (fn) => void (h.sigint = fn),
  };
  return { io, h, out: () => out.join(""), err: () => err.join(""), asked };
}

const ev = (e: object): HostEvent => ({ type: "ev", managerId: ID, ev: e });
const approval = (id: string, input: object = { command: "git status" }) =>
  ({ type: "approval", managerId: ID, approval: { id, tool: "Bash", input, status: "pending", kind: "tool" } }) as HostEvent;

describe("run: start", () => {
  test("starts in cwd with the prompt, streams text, shows tool one-liners dim on stderr, detaches after the turn", async () => {
    const host = fakeHost();
    const t = fakeIO({ eof: true });
    const done = runManager(["fix", "the", "bug", "--agent", "reviewer"], { ensure: noEnsure, io: t.io, cwd: "/work" });
    await until(host.ready);
    host.push(ev({ type: "delta", msgId: "m1", kind: "text", text: "Hel" }));
    host.push(ev({ type: "delta", msgId: "m1", kind: "text", text: "lo" }));
    host.push(ev({ type: "message", msgId: "m1", text: "Hello", toolUses: [{ id: "t1", name: "Bash", input: { command: "ls   -la" } }] }));
    host.push(ev({ type: "turn_end", subtype: "success", isError: false, costUsd: 0, durationMs: 1, terminalReason: null, userMessageUuid: null }));
    expect(await done).toBe(0);
    expect(host.calls[0]).toEqual({ verb: "start", args: { cwd: "/work", prompt: "fix the bug", agent: "reviewer", owner: true } });
    expect(t.out()).toBe(`Hello\n${DETACHED}`); // no duplicate: the message text was already streamed
    expect(t.err()).toContain("\x1b[2m· Bash ls -la\x1b[0m");
  });

  test("--division resolves to <id>-manager; without a flag the project default applies; an unknown id lists the ids", async () => {
    const { config } = addDivision(await loadConfig(), { id: "frontend", template: "frontend" });
    await saveConfig(setProjectDefault(config, "frontend", "/work"));
    const host = fakeHost();
    const eof = () => fakeIO({ eof: true });
    for (const [args, cwd, agent] of [[["--division", "frontend"], "/other", "frontend-manager"], [[], "/work/app", "frontend-manager"], [[], "/other", undefined]] as const) {
      expect(await runManager([...args], { ensure: noEnsure, io: eof().io, cwd })).toBe(0); // the fake manager is idle, so run detaches by itself
      expect(host.calls.filter((c) => c.verb === "start").at(-1)!.args).toEqual({ cwd, ...(agent ? { agent } : {}), owner: true });
    }
    await expect(runManager(["--division", "ghost"], { ensure: noEnsure, io: eof().io, cwd: "/work" })).rejects.toThrow("Divisions: default, frontend");
  });

  test("run inside Claude Code (an agent) is not an owner channel: owner: false, so an exhausted connection stays refused", async () => {
    const host = fakeHost();
    process.env.CLAUDECODE = "1";
    try {
      expect(await runManager([], { ensure: noEnsure, io: fakeIO({ eof: true }).io, cwd: "/work" })).toBe(0);
    } finally {
      delete process.env.CLAUDECODE;
    }
    expect(host.calls.find((c) => c.verb === "start")!.args).toMatchObject({ cwd: "/work", owner: false });
  });

  test("--separate is passed on; a typed line is a send with a uuid", async () => {
    const host = fakeHost();
    const t = fakeIO();
    const done = runManager(["--separate"], { ensure: noEnsure, io: t.io, cwd: "/work" });
    await until(host.ready);
    t.h.line("  more please ");
    await until(() => host.verbs().includes("send"));
    const send = host.calls.find((c) => c.verb === "send")!;
    expect(send.args).toMatchObject({ managerId: ID, text: "more please" });
    expect(send.args.uuid).toMatch(/^[0-9a-f-]{36}$/);
    expect(host.calls[0]!.args).toEqual({ cwd: "/work", separate: true, owner: true });
    t.h.end(); // a turn is open after the send: EOF waits for it
    host.push(ev({ type: "turn_end", subtype: "success", isError: false, costUsd: 0, durationMs: 1, terminalReason: null, userMessageUuid: null }));
    expect(await done).toBe(0);
  });

  test("a message without earlier deltas is printed; tool lines are hidden when stdout is not a TTY", async () => {
    const host = fakeHost();
    const t = fakeIO({ tty: false, eof: true });
    const done = runManager(["hi"], { ensure: noEnsure, io: t.io });
    await until(host.ready);
    host.push(ev({ type: "message", msgId: "m2", text: "plain", toolUses: [{ id: "t", name: "Read", input: {} }] }));
    host.push(ev({ type: "turn_end", subtype: "success", isError: false, costUsd: 0, durationMs: 1, terminalReason: null, userMessageUuid: null }));
    await done;
    expect(t.out()).toStartWith("plain\n");
    expect(t.err()).not.toContain("Read");
  });
});

describe("run: attach", () => {
  test("--attach subscribes without start and sends the prompt as a message", async () => {
    const host = fakeHost();
    const t = fakeIO({ eof: true });
    const done = runManager(["--attach", ID, "continue"], { ensure: noEnsure, io: t.io });
    await until(() => host.verbs().includes("send"));
    expect(host.verbs()).not.toContain("start");
    expect(host.verbs()[0]).toBe("status");
    host.push(ev({ type: "turn_end", subtype: "success", isError: false, costUsd: 0, durationMs: 1, terminalReason: null, userMessageUuid: null }));
    expect(await done).toBe(0);
  });

  test("an unknown id prints the cause and exits 1", async () => {
    fakeHost({ status: () => { throw new CliError(`manager ${ID} not found`, 1, "not_found"); } });
    const t = fakeIO();
    expect(await runManager(["--attach", ID], { ensure: noEnsure, io: t.io })).toBe(1);
    expect(t.err()).toContain("not found");
  });

  test("--attach with --separate is a usage error", async () => {
    await expect(runManager(["--attach", ID, "--separate"], { ensure: noEnsure, io: fakeIO().io })).rejects.toThrow("cannot be combined");
  });

  test("the manager exiting ends the session", async () => {
    const host = fakeHost();
    const t = fakeIO();
    const done = runManager(["--attach", ID], { ensure: noEnsure, io: t.io });
    await until(host.ready);
    host.push({ type: "status", managerId: ID, status: "exited", manager: { id: ID, exit: { reason: "owner" } } } as never);
    expect(await done).toBe(0);
    expect(t.out()).toContain("manager exited (owner)");
  });
});

describe("run: Ctrl-C", () => {
  test("first SIGINT interrupts the turn, a second within 2 s detaches", async () => {
    const host = fakeHost();
    const t = fakeIO();
    const done = runManager(["--attach", ID], { ensure: noEnsure, io: t.io });
    await until(host.ready);
    t.h.sigint();
    await until(() => host.verbs().includes("interrupt"));
    expect(host.calls.find((c) => c.verb === "interrupt")!.args).toEqual({ managerId: ID });
    expect(t.err()).toContain("interrupting");
    t.h.sigint();
    expect(await done).toBe(0);
    expect(t.out()).toBe(DETACHED);
    expect(host.verbs().filter((v) => v === "interrupt")).toHaveLength(1);
  });
});

describe("run: startup and ends", () => {
  test("Ctrl-C while the host check runs aborts with 130 and never starts a manager", async () => {
    const host = fakeHost();
    const t = fakeIO();
    const slowEnsure = async () => (await Bun.sleep(60), { started: true, pid: 1 });
    const done = runManager(["hi"], { ensure: slowEnsure, io: t.io });
    t.h.sigint();
    expect(await done).toBe(130);
    await Bun.sleep(100);
    expect(host.verbs()).not.toContain("start");
    expect(t.err()).toContain("interrupted during startup");
  });

  test("Ctrl-C while start is in flight aborts with 130", async () => {
    fakeHost({ startDelayMs: 200 });
    const t = fakeIO();
    const done = runManager(["hi"], { ensure: noEnsure, io: t.io });
    await Bun.sleep(30);
    t.h.sigint();
    expect(await done).toBe(130);
  });

  test("Ctrl-C right after start returned prints the reattach hint", async () => {
    const host = fakeHost();
    const t = fakeIO();
    const err = t.io.err;
    t.io.err = (text) => (err(text), text.startsWith("manager ") && t.h.sigint());
    expect(await runManager(["hi"], { ensure: noEnsure, io: t.io })).toBe(130);
    expect(host.verbs()).not.toContain("subscribe");
    expect(t.out()).toContain(`claude-manager run --attach ${ID}`);
  });

  test("a crash while attached exits 1 and prints the reason", async () => {
    const host = fakeHost();
    const t = fakeIO();
    const done = runManager(["--attach", ID], { ensure: noEnsure, io: t.io });
    await until(host.ready);
    host.push({ type: "status", managerId: ID, status: "exited", manager: { id: ID, exit: { reason: "crash-loop", detail: "3 restarts" } } } as never);
    expect(await done).toBe(1);
    expect(t.out()).toContain("manager exited (crash-loop: 3 restarts)");
  });

  test("suspended after stdin EOF exits 0 with the resume hint instead of waiting for a turn end", async () => {
    const host = fakeHost();
    const t = fakeIO();
    const done = runManager(["--attach", ID, "go"], { ensure: noEnsure, io: t.io });
    await until(host.ready);
    t.h.end(); // a turn is open (the prompt was sent), so EOF waits
    host.push({ type: "status", managerId: ID, status: "suspended", manager: { id: ID, exit: null } } as never);
    expect(await done).toBe(0);
    expect(t.out()).toContain(`manager suspended; resume with claude-manager run --attach ${ID}`);
  });
});

describe("run: approvals", () => {
  test("on a TTY: shows tool and summary, asks allow? [y/N], answers allow for y and deny for anything else", async () => {
    const host = fakeHost();
    const t = fakeIO({ answers: ["y", ""] });
    const done = runManager(["--attach", ID], { ensure: noEnsure, io: t.io });
    await until(host.ready);
    host.push(approval("ap1"));
    host.push(approval("ap2", { file_path: "/etc/hosts" }));
    await until(() => host.verbs().filter((v) => v === "approval.answer").length === 2);
    const answers = host.calls.filter((c) => c.verb === "approval.answer").map((c) => c.args);
    expect(answers).toEqual([
      { approvalId: "ap1", decision: "allow", by: "cli" },
      { approvalId: "ap2", decision: "deny", by: "cli" },
    ]);
    expect(t.asked).toEqual(["allow? [y/N] ", "allow? [y/N] "]);
    expect(t.err()).toContain("approval: Bash git status");
    expect(t.err()).toContain("approval: Bash /etc/hosts");
    t.h.sigint();
    t.h.sigint();
    await done;
  });

  test("an approval pending at attach time is asked too", async () => {
    const host = fakeHost({ pending: [{ id: "old", tool: "Bash", input: { command: "make" }, status: "pending" }] });
    const t = fakeIO({ answers: ["yes"] });
    const done = runManager(["--attach", ID], { ensure: noEnsure, io: t.io });
    await until(() => host.verbs().includes("approval.answer"));
    expect(host.calls.find((c) => c.verb === "approval.answer")!.args.decision).toBe("allow");
    t.h.sigint();
    t.h.sigint();
    await done;
  });

  test("without a TTY it prints that the approval waits in the dashboard and answers nothing", async () => {
    const host = fakeHost();
    const t = fakeIO({ tty: false, canAsk: false });
    const done = runManager(["--attach", ID], { ensure: noEnsure, io: t.io });
    await until(host.ready);
    host.push(approval("ap1"));
    await until(() => t.err().includes("waiting in the dashboard"));
    expect(t.asked).toEqual([]);
    expect(host.verbs()).not.toContain("approval.answer");
    t.h.sigint();
    t.h.sigint();
    await done;
  });
});

describe("run: host down", () => {
  test("prints the cause and exits 1", async () => {
    const ensure = async () => {
      throw new HostDownError("claude-manager host restart cap reached: boom");
    };
    const t = fakeIO();
    expect(await runManager(["hi"], { ensure, io: t.io })).toBe(1);
    expect(t.err()).toContain("restart cap reached: boom");
  });

  test("run is an explicit start: it asks ensureHost to clear the owner-stop marker", async () => {
    const seen: unknown[] = [];
    const ensure = async (o: unknown) => {
      seen.push(o);
      throw new HostDownError("stop here");
    };
    expect(await runManager(["hi"], { ensure: ensure as never, io: fakeIO().io })).toBe(1);
    expect(seen).toEqual([{ allowStart: true, explicit: true }]);
  });

  test("the host disappearing mid-session exits 1", async () => {
    const host = fakeHost();
    const t = fakeIO();
    const done = runManager(["--attach", ID], { ensure: noEnsure, io: t.io });
    await until(host.ready);
    stops.splice(0).forEach((s) => s());
    expect(await done).toBe(1);
  });
});

test("summarize picks the command, path or url and cuts long text", () => {
  expect(summarize({ command: "git\nstatus" })).toBe("git status");
  expect(summarize({ file_path: "/a/b" })).toBe("/a/b");
  expect(summarize({ x: 1 })).toBe('{"x":1}');
  expect(summarize({ command: "x".repeat(200) })).toHaveLength(81);
  expect(summarize(null)).toBe("{}");
});
