import { test, expect, describe } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  classify, crashHistory, nextResume, crashNote, ringFacts, RESUME_BACKOFF_MS, NOTE_MAX_CHARS, NOTE_MAX_TOOLS, reapOrphans, rebuildFromOwned,
  type ClassifyContext,
} from "../src/host/crash.recovery.ts";
import { OpenCalls, Ring } from "../src/host/chat.ring.ts";
import type { ToolUse, UiEvent } from "../src/host/chat.events.ts";
import { useTempHome } from "./test.home.ts";
import { posixOnly } from "./test.platform.ts";

const home = useTempHome();

const idle: ClassifyContext = { turnRunning: false, openCalls: [], pendingApprovals: 0 };
const bash = (id: string, command: string): ToolUse => ({ id, name: "Bash", input: { command } });

describe("classify", () => {
  test("owner-driven exits are owner; an interrupt only when the owner did it", () => {
    for (const reason of ["stopped", "ok"] as const) expect(classify({ reason }, idle)).toBe("owner");
    expect(classify({ reason: "interrupted" }, { ...idle, cut: { by: "owner" } })).toBe("owner");
    expect(classify({ reason: "interrupted" }, idle)).toBe("cut"); // nobody recorded: never assumed to be a person
  });
  test("bg-session and missing transcript", () => {
    expect(classify({ reason: "bg-session" }, idle)).toBe("bg-session");
    expect(classify({ reason: "missing-transcript" }, idle)).toBe("missing-transcript");
  });
  test("ringFacts: init seen, and an auth failure as the last event", () => {
    expect(ringFacts([])).toEqual({ initSeen: false, authFailure: false });
    const meta = { type: "meta" as const, sessionId: "s", model: "m", toolsCount: 0, capabilities: [], cwd: "/", unknown: 0 };
    expect(ringFacts([meta, { type: "retry", attempt: 1, max: 3, delayMs: 1, error: "authentication_failed" }])).toEqual({ initSeen: true, authFailure: true });
    expect(ringFacts([meta, { type: "message", msgId: "m", text: "", toolUses: [], error: "billing_error" }]).authFailure).toBe(true);
    expect(ringFacts([meta, { type: "message", msgId: "m", text: "ok", toolUses: [] }]).authFailure).toBe(false);
  });
  test("host restart has no exit", () => {
    expect(classify(null, idle)).toBe("host-restart");
  });
  test("crash after a send but before init, or after an auth failure, is startup-failed", () => {
    expect(classify({ reason: "crash" }, { ...idle, initSeen: false, sent: true })).toBe("startup-failed");
    expect(classify({ reason: "crash" }, { ...idle, authFailure: true })).toBe("startup-failed");
  });
  test("an idle resumed child that never got a message and dies is an idle crash", () => {
    expect(classify({ reason: "crash" }, { ...idle, initSeen: false, sent: false })).toBe("crash");
    expect(classify({ reason: "crash" }, { ...idle, initSeen: false })).toBe("crash");
  });
  test("idle crash and mid-turn crash with a safe call are crash", () => {
    expect(classify({ reason: "crash" }, idle)).toBe("crash");
    expect(classify({ reason: "crash" }, { turnRunning: true, openCalls: [bash("a", "bun test")], pendingApprovals: 0 })).toBe("crash");
  });
  test("open git call or pending approval mid-turn is crash-unsafe", () => {
    expect(classify({ reason: "crash" }, { turnRunning: true, openCalls: [bash("a", "git push origin main")], pendingApprovals: 0 })).toBe("crash-unsafe");
    expect(classify({ reason: "crash" }, { turnRunning: true, openCalls: [], pendingApprovals: 1 })).toBe("crash-unsafe");
  });
  test("open push or host-control calls mid-turn are crash-unsafe", () => {
    const running = (command: string) => ({ turnRunning: true, openCalls: [bash("a", command)], pendingApprovals: 0 });
    for (const cmd of ["npm publish", "git push origin main", "gh pr merge 4", "claude-manager host stop", "nc -U ~/.claude-manager/host/host.sock"]) {
      expect(classify({ reason: "crash" }, running(cmd))).toBe("crash-unsafe");
    }
    expect(classify({ reason: "crash" }, running("bun test"))).toBe("crash");
  });
  test("a non-Bash tool named like git is not unsafe", () => {
    const call: ToolUse = { id: "a", name: "Read", input: { command: "git" } };
    expect(classify({ reason: "crash" }, { turnRunning: true, openCalls: [call], pendingApprovals: 0 })).toBe("crash");
  });
});

describe("nextResume", () => {
  const cfg = { crashMaxResumes: 3, crashWindowMin: 10 };
  const now = Date.parse("2026-11-28T12:00:00Z");
  const ago = (min: number) => new Date(now - min * 60_000).toISOString();
  test("first attempt uses the first backoff", () => {
    expect(nextResume([], now, cfg)).toBe(RESUME_BACKOFF_MS[0]);
  });
  test("backoff grows with recent attempts", () => {
    expect(nextResume([ago(1)], now, cfg)).toBe(RESUME_BACKOFF_MS[1]);
    expect(nextResume([ago(1), ago(2)], now, cfg)).toBe(RESUME_BACKOFF_MS[2]);
  });
  test("cap inside the window returns null", () => {
    expect(nextResume([ago(1), ago(2), ago(3)], now, cfg)).toBeNull();
  });
  test("restarts outside the window do not count", () => {
    expect(nextResume([ago(30), ago(20), ago(11)], now, cfg)).toBe(RESUME_BACKOFF_MS[0]);
  });
  test("crashMaxResumes 0 never resumes", () => {
    expect(nextResume([], now, { ...cfg, crashMaxResumes: 0 })).toBeNull();
  });
});

describe("crashHistory", () => {
  const cfg = { crashMaxResumes: 3, crashWindowMin: 10 };
  const now = Date.parse("2026-11-28T12:00:00Z");
  const ago = (min: number) => new Date(now - min * 60_000).toISOString();
  test("adds this crash, drops ones outside the window; the delay counts only the previous crashes", () => {
    expect(crashHistory([ago(30), ago(2)], now, cfg)).toEqual({ restarts: [ago(2), new Date(now).toISOString()], loop: false, delayMs: RESUME_BACKOFF_MS[1] });
  });
  test("first crash waits 10 s, second 60 s, third 5 min, fourth is a loop", () => {
    expect(crashHistory([], now, cfg)).toMatchObject({ loop: false, delayMs: 10_000 });
    expect(crashHistory([ago(2)], now, cfg)).toMatchObject({ loop: false, delayMs: 60_000 });
    expect(crashHistory([ago(2), ago(1)], now, cfg)).toMatchObject({ loop: false, delayMs: 300_000 });
    expect(crashHistory([ago(3), ago(2), ago(1)], now, cfg)).toMatchObject({ loop: true, delayMs: null });
  });
  test("crashMaxResumes 0: no delay and never a loop", () => {
    expect(crashHistory([ago(2), ago(1)], now, { ...cfg, crashMaxResumes: 0 })).toMatchObject({ loop: false, delayMs: null });
  });
});

describe("crashNote", () => {
  const msg = (toolUses: ToolUse[]) => ({ type: "message" as const, msgId: "m", text: "SECRET prompt text", toolUses });
  /** The note for a child that emitted `events` (ring and open calls fed alike, as the chat process does). */
  const noteOf = (events: UiEvent[], at?: Date) => {
    const ring = new Ring();
    const open = new OpenCalls();
    for (const e of events) {
      ring.push(e);
      open.track(e);
    }
    return crashNote(ring, open.list(), at);
  };
  test("names the open tool and never includes input text", () => {
    const note = noteOf([msg([bash("a", "echo TOPSECRET")])], new Date(2026, 10, 28, 14, 2, 11));
    expect(note).toContain("14:02:11");
    expect(note).toContain("Last action: Bash (no result recorded");
    expect(note).not.toContain("TOPSECRET");
    expect(note).not.toContain("SECRET prompt");
  });
  test("a finished last call is reported as finished", () => {
    const note = noteOf([msg([bash("a", "ls")]), { type: "tool_result", toolUseId: "a", isError: false, preview: "x" }]);
    expect(note).toContain("it had finished");
    expect(note).toContain("Open when it crashed: nothing");
  });
  test("empty ring", () => {
    expect(noteOf([])).toContain("Last action: none recorded");
  });
  test("caps listed tools and total length, sanitizes names", () => {
    const note = noteOf([
      msg(Array.from({ length: 12 }, (_, i) => ({ id: `t${i}`, name: `Tool_${i}`, input: {} }))),
      msg([{ id: "x", name: "Bad name `rm -rf`\n" + "z".repeat(500), input: {} }]),
    ]);
    expect(note.length).toBeLessThanOrEqual(NOTE_MAX_CHARS);
    expect(note).toContain(`and ${13 - NOTE_MAX_TOOLS} more`);
    expect(note).not.toContain("`");
    expect(note).not.toContain("\n");
  });
});

// Real children whose argv `ps` reads; the Windows reap (rows from Win32_Process) is in windows.process.test.ts.
const posix = posixOnly("reads a child's argv with ps and kills its process group");

describe("host boot recovery", () => {
  const ID = "aaaaaaaa-1111-4222-8333-444444444444"; // test-only
  const sleeper = (...argv: string[]) => Bun.spawn(["bun", "-e", "setInterval(() => {}, 1000)", ...argv], { detached: true, stdout: "ignore", stderr: "ignore" });

  posix.test("a leftover claude child of a record is killed; other pids are left alone", async () => {
    const orphan = sleeper("claude", "--resume", ID); // claims to be the host's claude child for this session
    const stranger = sleeper("claude", "--resume", "someone-else");
    await Bun.sleep(300);
    const logs: string[] = [];
    const killed = reapOrphans(
      [{ id: ID, pid: orphan.pid }, { id: "bbbbbbbb-1111-4222-8333-444444444444", pid: stranger.pid }, { id: "self", pid: process.pid }, { id: "none", pid: null }],
      { log: (l) => logs.push(l), waitMs: 200 },
    );
    expect(killed).toEqual([ID]);
    await orphan.exited;
    expect(orphan.signalCode).toBe("SIGTERM");
    expect(logs[0]).toContain(`leftover claude process ${orphan.pid}`);
    expect(stranger.exitCode).toBeNull(); // still running
    stranger.kill("SIGKILL");
  });

  test("records rebuilt from owned.json come back suspended with the transcript's cwd, or not at all", () => {
    const dir = join(home.home, "t");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "a.jsonl"), `${JSON.stringify({ type: "user", cwd: "/work/a" })}\n`);
    writeFileSync(join(dir, "b.jsonl"), `${JSON.stringify({ type: "user" })}\n`);
    const find = (id: string) => (id === "c" ? null : join(dir, `${id}.jsonl`));
    const logs: string[] = [];
    const recs = rebuildFromOwned({ now: new Date(0), log: (l) => logs.push(l), owned: () => ({ a: 1, b: 1, c: 1 }), find, scan: () => [] });
    expect(recs).toEqual([expect.objectContaining({ id: "a", cwd: "/work/a", status: "suspended", pinned: false, transcriptPath: join(dir, "a.jsonl") })]);
    expect(logs).toHaveLength(2);
    expect(rebuildFromOwned({ now: new Date(0), log: () => undefined, owned: () => { throw new Error("broken"); } })).toEqual([]);
  });

  posix.test("several orphans share one grace period instead of waiting per orphan", async () => {
    const ids = ["cccccccc-1111-4222-8333-444444444444", "dddddddd-1111-4222-8333-444444444444"]; // test-only
    // Ignores SIGTERM, so each one needs the full wait before its SIGKILL.
    const stubborn = (id: string) => Bun.spawn(["bun", "-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)", "claude", id], { detached: true, stdout: "ignore", stderr: "ignore" });
    const kids = ids.map(stubborn);
    await Bun.sleep(300);
    const t0 = Date.now();
    const killed = reapOrphans(ids.map((id, i) => ({ id, pid: kids[i]!.pid })), { log: () => undefined, waitMs: 400 });
    expect(Date.now() - t0).toBeLessThan(750); // one wait, not two
    expect(killed).toEqual(ids);
    await Promise.all(kids.map((k) => k.exited));
    expect(kids.map((k) => k.signalCode)).toEqual(["SIGKILL", "SIGKILL"]);
  });

  test("a rebuilt record gets the pid of its leftover child: a claude process naming it whose parent is init", () => {
    const dir = join(home.home, "t");
    mkdirSync(dir, { recursive: true });
    for (const id of ["a", "b", "c"]) writeFileSync(join(dir, `${id}.jsonl`), `${JSON.stringify({ type: "user", cwd: "/work" })}\n`);
    const find = (id: string) => join(dir, `${id}.jsonl`);
    const scan = () => [
      { pid: 101, ppid: 1, command: "/usr/local/bin/claude --resume a --output-format stream-json" },
      { pid: 102, ppid: 4242, command: "claude --resume b" }, // the owner's terminal: its shell is the parent
      { pid: 103, ppid: 1, command: "bun -e x claude c" }, // not Claude Code
    ];
    const recs = rebuildFromOwned({ now: new Date(0), log: () => undefined, owned: () => ({ a: 1, b: 1, c: 1 }), find, scan, platform: "linux" }); // the Unix rule; Windows: windows.process.test.ts
    expect(recs.map((r) => [r.id, r.pid])).toEqual([["a", 101], ["b", null], ["c", null]]);
    const logs: string[] = [];
    const failed = rebuildFromOwned({ now: new Date(0), log: (l) => logs.push(l), owned: () => ({ a: 1 }), find, scan: () => { throw new Error("no ps"); }, platform: "linux" });
    expect(failed.map((r) => r.pid)).toEqual([null]); // fail safe: nothing to kill
    expect(logs[0]).toContain("listing processes failed");
  });
});
