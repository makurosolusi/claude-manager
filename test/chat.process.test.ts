import { describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { PtyProcess } from "../src/host/pty.process.ts";
import { chatArgv } from "../src/host/chat.argv.ts";
import type { UiEvent } from "../src/host/chat.events.ts";
import type { PermissionRequest } from "../src/host/chat.permission.ts";
import { classifyExit, createLineSplitter } from "../src/host/chat.lines.ts";
import { ChatProcess, type ChatTimeouts } from "../src/host/chat.process.ts";
import { isWin, posixOnly, sleepArgv } from "./test.platform.ts";

const FAKE = join(import.meta.dir, "fixtures", "fake-claude.ts");
const SID = "11111111-2222-4333-8444-555555555555"; // test-only

/** Spawns fake-claude as the chat child, collecting events and permission requests. */
function start(fixture: string, mode: "new" | "resume" = "new", env: Record<string, string> = {}, timeouts?: Partial<ChatTimeouts>) {
  const cp = ChatProcess.spawn(["bun", FAKE, ...chatArgv({ id: SID, mode })], {
    cwd: import.meta.dir,
    env: { PATH: process.env.PATH ?? "", FAKE_CLAUDE_FIXTURE: fixture, ...env },
    timeouts,
  });
  const events: UiEvent[] = [];
  const perms: PermissionRequest[] = [];
  cp.onEvent((e) => events.push(e));
  cp.onPermission((r) => perms.push(r));
  const until = async <T>(get: () => T | undefined, what: string, ms = 5000): Promise<T> => {
    const deadline = Date.now() + ms;
    for (;;) {
      const v = get();
      if (v !== undefined) return v;
      if (Date.now() > deadline) throw new Error(`${fixture}: no ${what} within ${ms} ms; events ${events.map((e) => e.type).join(",")}`);
      await Bun.sleep(10);
    }
  };
  const turnEnd = (uuid: string) => until(() => events.find((e) => e.type === "turn_end" && e.userMessageUuid === uuid), `turn_end for ${uuid}`);
  return { cp, events, perms, until, turnEnd };
}

describe("createLineSplitter", () => {
  test("joins lines split across chunks and multi-byte characters, skips blanks, flushes the tail", () => {
    const out: string[] = [];
    const s = createLineSplitter((l) => out.push(l));
    const bytes = new TextEncoder().encode('{"a":"é"}\n\n{"b":1}\n{"c":"日本"}');
    s.push(new Uint8Array()); // an empty chunk is harmless
    let prev = 0;
    for (const cut of [3, 7, 9, 14, 22, 27, 30, bytes.length]) {
      s.push(bytes.slice(prev, cut));
      prev = cut;
    }
    expect(out).toEqual(['{"a":"é"}', '{"b":1}']);
    s.end();
    expect(out).toEqual(['{"a":"é"}', '{"b":1}', '{"c":"日本"}']);
  });
});

describe("classifyExit", () => {
  const f = { stopping: false, interruptSignalled: false };
  test("markers, then stop, then interrupt, then the code", () => {
    expect(classifyExit(1, "No conversation found with session ID: x\n", { ...f, stopping: true })).toBe("missing-transcript");
    expect(classifyExit(1, "Error: That session is running in the background (4b0cf840).", f)).toBe("bg-session");
    expect(classifyExit(null, "", { stopping: true, interruptSignalled: true })).toBe("stopped");
    expect(classifyExit(null, "", { ...f, interruptSignalled: true })).toBe("interrupted");
    expect(classifyExit(0, "", f)).toBe("ok");
    expect(classifyExit(1, "boom", f)).toBe("crash");
  });
});

describe("ChatProcess with fake-claude", () => {
  test("multi-turn in one process; idle stop exits fast as stopped; ring holds the last turn", async () => {
    const t = start("multi-turn");
    t.cp.send("the codeword is PELICAN", "u-1"); // no wait for init (the CLI emits it only after this)
    await t.turnEnd("u-1");
    t.cp.send("what is the codeword?", "u-2");
    const end = await t.turnEnd("u-2");
    expect(end).toMatchObject({ subtype: "success", costUsd: 0.0023 });
    expect(t.events.filter((e) => e.type === "meta")).toHaveLength(2);
    expect(t.events.find((e) => e.type === "meta")).toMatchObject({ sessionId: SID });
    const ring = t.cp.ring.snapshot();
    expect(ring[0]).toMatchObject({ type: "lifecycle", state: "started" });
    expect(ring.filter((e) => e.type === "delta")).toMatchObject([{ type: "delta", msgId: "msg_2", kind: "text", text: "PELICAN" }]);
    expect(ring.every((e) => typeof (e as { at?: unknown }).at === "number")).toBe(true); // the host stamps every published event
    let onExitArgs: unknown[] = [];
    t.cp.onExit((...a) => (onExitArgs = a));
    const began = Date.now();
    const exit = await t.cp.stop();
    expect(Date.now() - began).toBeLessThan(2000);
    expect(exit).toEqual({ code: 0, signal: null, reason: "stopped", stderrTail: "" });
    expect(onExitArgs).toEqual([exit, []]);
    expect(await t.cp.stop()).toBe(exit); // idempotent
    expect(() => t.cp.send("late", "u-3")).toThrow("stdin is closed");
  });

  test("interrupt: control message acked, turn ends interrupted, process stays alive", async () => {
    const t = start("interrupt");
    t.cp.send("run sleep 60", "u-1");
    await t.until(() => t.events.find((e) => e.type === "message"), "tool_use message");
    expect(t.cp.openToolCalls().map((c) => c.id)).toEqual(["toolu_1"]);
    expect(await t.cp.interrupt()).toBe("ack");
    expect(await t.turnEnd("u-1")).toMatchObject({ terminalReason: "interrupted", isError: true });
    expect(t.cp.openToolCalls()).toEqual([]);
    expect((await t.cp.stop()).reason).toBe("stopped");
  });

  test("permission allow: request surfaced, answered with the original input, turn completes", async () => {
    const t = start("permission-allow");
    t.cp.send("run git status", "u-1");
    const req = await t.until(() => t.perms[0], "permission request");
    expect(req).toEqual({ requestId: "p1", toolName: "Bash", input: { command: "git status", description: "Show status" }, toolUseId: "toolu_1", agentId: null, suggestions: expect.any(Array) });
    expect(req.suggestions.length).toBeGreaterThan(0); // the fixture carries the CLI's suggestions
    expect(t.cp.pendingPermissions()).toEqual([req]);
    expect(t.cp.answerPermission("p1", { behavior: "allow" })).toBe(true);
    expect(t.cp.answerPermission("p1", { behavior: "allow" })).toBe(false); // first answer wins
    expect(await t.turnEnd("u-1")).toMatchObject({ subtype: "success" });
    expect(t.events.some((e) => e.type === "tool_result" && !e.isError)).toBe(true);
    expect((await t.cp.stop()).code).toBe(0); // the fake exits 2 on a wrong behavior
  });

  test("permission deny: the turn continues and records the denial", async () => {
    const t = start("permission-deny");
    t.cp.send("run git status", "u-1");
    const req = await t.until(() => t.perms[0], "permission request");
    expect(t.cp.answerPermission(req.requestId, { behavior: "deny", message: "Denied by owner" })).toBe(true);
    await t.turnEnd("u-1");
    expect(t.events.find((e) => e.type === "tool_result")).toMatchObject({ isError: true, preview: "Denied by owner" });
    expect((await t.cp.stop()).code).toBe(0);
  });

  test("crash mid-turn: reason crash with the stderr tail", async () => {
    const t = start("crash");
    t.cp.send("write a long essay", "u-1");
    const exit = await t.cp.exited;
    expect(exit).toEqual({ code: 1, signal: null, reason: "crash", stderrTail: "Error: simulated crash mid-turn\n" });
    expect(t.events.filter((e) => e.type === "delta")).toHaveLength(2);
  });

  test("crash with a tool call open: onExit gets the open calls", async () => {
    const t = start("permission-allow", "new", { FAKE_CLAUDE_CRASH_AFTER: "6" }); // 6th line = the tool_use assistant
    const got = new Promise<unknown[]>((r) => t.cp.onExit((exit, open) => r([exit.reason, open.map((c) => c.id)])));
    t.cp.send("run git status", "u-1");
    expect(await got).toEqual(["crash", ["toolu_1"]]);
  });

  test("resume of a missing transcript: typed reason, no stdin needed", async () => {
    const t = start("resume-missing", "resume");
    const exit = await t.cp.exited;
    expect(exit.reason).toBe("missing-transcript");
    expect(exit.code).toBe(1);
    expect(exit.stderrTail).toBe(`No conversation found with session ID: ${SID}\n`);
    expect(t.events).toEqual([expect.objectContaining({ type: "turn_end", isError: true })]);
    expect(await t.cp.interrupt()).toBe("exited");
  });

  test("stopTask (real capture): the stop is confirmed by task events, a repeat still acks, no ack times out", async () => {
    const task = "a2768f008f6627d26"; // test-only: the capture's agentId
    const t = start("worker-tasks", "new", {}, { stopTaskAckMs: 300 });
    t.cp.send("launch a background sleeper", "u-1");
    await t.turnEnd("u-1");
    const worker = await t.until(() => t.events.find((e) => e.type === "worker" && e.toolUses), "worker tool use");
    expect(worker).toMatchObject({ toolUses: [{ input: { command: "sleep 45" } }] }); // subscribers get inputs
    expect(t.cp.ring.snapshot().find((e) => e.type === "worker" && e.toolUses)).toMatchObject({ toolUses: [{ id: "toolu_01GBeViu3s1qZVSLdRzYUC2E", name: "Bash" }] });
    expect(JSON.stringify(t.cp.ring.snapshot())).not.toContain(`"command":"sleep 45"`); // the ring replays to clients
    expect(await t.cp.stopTask(task)).toBe("ack");
    const stopped = (phase: string) => t.until(() => t.events.find((e) => e.type === "task" && e.phase === phase), `task ${phase}`);
    expect(await stopped("updated")).toMatchObject({ taskId: task, status: "stopped" }); // patch.status "killed"
    expect(await stopped("notification")).toMatchObject({ taskId: task, status: "stopped" });
    expect(await t.cp.stopTask(task)).toBe("ack"); // 2.1.332 acks success for an already stopped task too (PLAN/13 W-F2)
    await expect(t.cp.stopTask(task)).rejects.toThrow(`stop_task ${task} for session ${SID} (pid ${t.cp.pid}) failed: no ack within 300 ms`);
    await t.cp.stop();
    await expect(t.cp.stopTask(task)).rejects.toThrow("the child exited");
  });

  test("onExit registered after the exit still fires", async () => {
    const t = start("resume-missing", "resume");
    await t.cp.exited;
    const reason = await new Promise((r) => t.cp.onExit((e) => r(e.reason)));
    expect(reason).toBe("missing-transcript");
  });
});

// Windows ends the child at the first step (taskkill /T /F): there is no SIGINT or SIGTERM a child could ignore.
const posix = posixOnly("a child that ignores SIGINT or SIGTERM");

describe("ChatProcess stop escalation", () => {
  // The fake always exits on stdin EOF, so a stand-in that ignores EOF (and optionally SIGINT, SIGTERM) drives escalation.
  const stubborn = (ignoreSigint: boolean, prelude = "") =>
    ChatProcess.spawn(["bun", "-e", `${prelude} ${ignoreSigint ? "process.on('SIGINT', () => {});" : ""} setInterval(() => {}, 1000);`], {
      cwd: import.meta.dir,
      env: { PATH: process.env.PATH ?? "" },
      timeouts: { sigintAfterMs: 150, sigtermAfterMs: 150, sigkillAfterMs: 150 },
    });
  const IGNORE_TERM = "process.on('SIGTERM', () => {});";
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false; // ESRCH: gone
    }
  };

  posix.test("SIGTERM ignored too: SIGKILL after sigkillAfterMs more, and stop settles", async () => {
    const cp = stubborn(true, IGNORE_TERM);
    await Bun.sleep(300);
    const began = Date.now();
    const exit = await cp.stop();
    expect(exit).toMatchObject({ signal: "SIGKILL", reason: "stopped" });
    expect(Date.now() - began).toBeGreaterThanOrEqual(440);
  });

  test("the stop signals the whole process group, so a tool subprocess dies with the child", async () => {
    const cp = stubborn(true, `${IGNORE_TERM} const g = Bun.spawn(${JSON.stringify(sleepArgv(30))}); console.error("grandchild " + g.pid);`);
    await Bun.sleep(300);
    const exit = await cp.stop();
    const grandchild = Number(/grandchild (\d+)/.exec(exit.stderrTail)?.[1]);
    expect(grandchild).toBeGreaterThan(1);
    for (const end = Date.now() + 2000; alive(grandchild) && Date.now() < end; ) await Bun.sleep(20);
    expect(alive(grandchild)).toBe(false);
  });

  test("stdin close ignored: SIGINT after sigintAfterMs", async () => {
    const cp = stubborn(false);
    await Bun.sleep(300); // let bun install its handlers
    const began = Date.now();
    const exit = await cp.stop();
    const took = Date.now() - began;
    // Windows: the SIGINT step is taskkill /T /F, so the child exits with code 1 and no signal.
    expect(exit).toMatchObject(isWin ? { reason: "stopped", code: 1 } : { signal: "SIGINT", reason: "stopped", code: null });
    expect(took).toBeGreaterThanOrEqual(140);
    expect(took).toBeLessThan(290);
  });

  posix.test("SIGINT ignored too: SIGTERM after sigtermAfterMs more", async () => {
    const cp = stubborn(true);
    await Bun.sleep(300);
    const began = Date.now();
    const exit = await cp.stop();
    const took = Date.now() - began;
    expect(exit).toMatchObject({ signal: "SIGTERM", reason: "stopped" });
    expect(took).toBeGreaterThanOrEqual(290);
    expect(took).toBeLessThan(1000);
  });

  test("interrupt without an ack falls back to SIGINT; the exit reads interrupted", async () => {
    const cp = ChatProcess.spawn(["bun", "-e", "setInterval(() => {}, 1000);"], {
      cwd: import.meta.dir,
      env: { PATH: process.env.PATH ?? "" },
      timeouts: { interruptAckMs: 100 },
    });
    await Bun.sleep(300);
    expect(await cp.interrupt()).toBe("signal");
    expect(await cp.exited).toMatchObject({ signal: "SIGINT", reason: "interrupted" });
  });

  test("send rejects a message over 32 KiB", async () => {
    const t = start("multi-turn");
    expect(() => t.cp.send("x".repeat(32 * 1024 + 1), "u-big")).toThrow("limit is 32768");
    await t.cp.stop();
  });
});

describe("a child that cannot start", () => {
  test("a binary that is not on PATH is a 409 CliError naming it, not a plain 500", () => {
    const starts = [
      () => ChatProcess.spawn(["claude-not-installed-xyz"], { cwd: tmpdir(), env: {} }),
      () => PtyProcess.spawn(["claude-not-installed-xyz"], { cwd: tmpdir(), env: {}, cols: 80, rows: 24 }),
    ];
    for (const start of starts) {
      const err = (() => { try { start(); } catch (e) { return e; } })();
      expect(err).toBeInstanceOf(CliError);
      expect((err as CliError).reason).toBe("conflict");
      expect((err as CliError).message).toContain("claude-not-installed-xyz");
    }
  });
});

/** A child that answers `set_permission_mode` like the real CLI (ack `{mode}`), or never (`silent`), and echoes each user line as an assistant text. */
function modeChild(behavior: "ack" | "silent", extra: Partial<ChatTimeouts> = {}) {
  const script = `
    const silent = ${behavior === "silent"};
    for await (const line of console) {
      const m = JSON.parse(line);
      if (m.request?.subtype === "set_permission_mode" && !silent) console.log(JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: { mode: m.request.mode } } }));
      if (m.type === "user") console.log(JSON.stringify({ type: "assistant", message: { id: "m1", content: [{ type: "text", text: line }] } }));
    }`;
  const cp = ChatProcess.spawn(["bun", "-e", script], { cwd: import.meta.dir, env: { PATH: process.env.PATH ?? "" }, timeouts: extra });
  const events: UiEvent[] = [];
  cp.onEvent((e) => events.push(e));
  return { cp, events };
}

describe("ChatProcess permission mode and images", () => {
  test("setPermissionMode resolves with the acked mode", async () => {
    const { cp } = modeChild("ack");
    expect(await cp.setPermissionMode("plan")).toEqual({ applied: true, mode: "plan" });
    await cp.stop();
  });

  test("setPermissionMode falls back (applied false, with the cause) when no ack comes in time", async () => {
    const { cp } = modeChild("silent", { setPermissionModeAckMs: 100 });
    const r = await cp.setPermissionMode("plan");
    expect(r).toMatchObject({ applied: false });
    expect((r as { reason: string }).reason).toContain("no ack within 100 ms");
    await cp.stop();
  });

  test("setPermissionMode on a stopped child is a fallback, not a throw", async () => {
    const { cp } = modeChild("ack");
    await cp.stop();
    expect(await cp.setPermissionMode("plan")).toMatchObject({ applied: false });
  });

  test("send puts each image right after its label, before the text; no images keeps the plain string", async () => {
    const { cp, events } = modeChild("ack");
    const img = { type: "image" as const, source: { type: "base64" as const, media_type: "image/png", data: "AAAA" } };
    cp.send("what is this?", "u-1", [img, { ...img, tag: { name: "login.png" } }]);
    cp.send("plain", "u-2");
    const sent = async (n: number) => {
      for (let i = 0; i < 200 && events.filter((e) => e.type === "message").length <= n; i++) await Bun.sleep(10);
      return JSON.parse((events.filter((e) => e.type === "message")[n] as Extract<UiEvent, { type: "message" }>).text);
    };
    expect((await sent(0)).message.content).toEqual([
      { type: "text", text: "Image 1:" }, img, { type: "text", text: "Image 2 (login.png):" }, img, { type: "text", text: "what is this?" },
    ]);
    expect((await sent(1)).message.content).toBe("plain");
    await cp.stop();
  });
});

describe("spawn failure codes", () => {
  const spawn = (cwd: string) => () => ChatProcess.spawn(["/no/such/claude-binary"], { cwd, env: {} });

  test("a binary that is not there is a conflict coded claude-missing; a missing folder is not that", () => {
    expect(spawn(tmpdir())).toThrow(expect.objectContaining({ reason: "conflict", code: "claude-missing" }));
    expect(spawn(join(tmpdir(), "no-such-folder-for-claude"))).toThrow(expect.objectContaining({ reason: "conflict", code: undefined }));
  });
});
