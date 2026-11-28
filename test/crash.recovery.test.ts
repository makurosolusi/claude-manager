import { test, expect, describe } from "bun:test";
import { classify, crashHistory, nextResume, crashNote, ringFacts, RESUME_BACKOFF_MS, NOTE_MAX_CHARS, NOTE_MAX_TOOLS, type ClassifyContext } from "../src/host/crash.recovery.ts";
import { Ring } from "../src/host/chat.ring.ts";
import type { ToolUse } from "../src/host/chat.events.ts";

const idle: ClassifyContext = { turnRunning: false, openCalls: [], pendingApprovals: 0 };
const bash = (id: string, command: string): ToolUse => ({ id, name: "Bash", input: { command } });

describe("classify", () => {
  test("owner-driven exits are owner", () => {
    for (const reason of ["stopped", "interrupted", "ok"] as const) expect(classify({ reason }, idle)).toBe("owner");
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
  test("crash before init or after an auth failure is startup-failed", () => {
    expect(classify({ reason: "crash" }, { ...idle, initSeen: false })).toBe("startup-failed");
    expect(classify({ reason: "crash" }, { ...idle, authFailure: true })).toBe("startup-failed");
  });
  test("idle crash and mid-turn crash with a safe call are crash", () => {
    expect(classify({ reason: "crash" }, idle)).toBe("crash");
    expect(classify({ reason: "crash" }, { turnRunning: true, openCalls: [bash("a", "bun test")], pendingApprovals: 0 })).toBe("crash");
  });
  test("open git call or pending approval mid-turn is crash-unsafe", () => {
    expect(classify({ reason: "crash" }, { turnRunning: true, openCalls: [bash("a", "git push origin main")], pendingApprovals: 0 })).toBe("crash-unsafe");
    expect(classify({ reason: "crash" }, { turnRunning: true, openCalls: [], pendingApprovals: 1 })).toBe("crash-unsafe");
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
  test("adds this crash, drops ones outside the window", () => {
    expect(crashHistory([ago(30), ago(2)], now, cfg)).toEqual({ restarts: [ago(2), new Date(now).toISOString()], loop: false });
  });
  test("the crashMaxResumes-th crash inside the window is a loop", () => {
    expect(crashHistory([ago(1), ago(2)], now, cfg).loop).toBe(true);
  });
});

describe("crashNote", () => {
  const msg = (toolUses: ToolUse[]) => ({ type: "message" as const, msgId: "m", text: "SECRET prompt text", toolUses });
  test("names the open tool and never includes input text", () => {
    const ring = new Ring();
    ring.push(msg([bash("a", "echo TOPSECRET")]));
    const note = crashNote(ring, new Date(2026, 10, 28, 14, 2, 11));
    expect(note).toContain("14:02:11");
    expect(note).toContain("Last action: Bash (no result recorded");
    expect(note).not.toContain("TOPSECRET");
    expect(note).not.toContain("SECRET prompt");
  });
  test("a finished last call is reported as finished", () => {
    const ring = new Ring();
    ring.push(msg([bash("a", "ls")]));
    ring.push({ type: "tool_result", toolUseId: "a", isError: false, preview: "x" });
    const note = crashNote(ring);
    expect(note).toContain("it had finished");
    expect(note).toContain("Open when it crashed: nothing");
  });
  test("empty ring", () => {
    expect(crashNote(new Ring())).toContain("Last action: none recorded");
  });
  test("caps listed tools and total length, sanitizes names", () => {
    const ring = new Ring();
    ring.push(msg(Array.from({ length: 12 }, (_, i) => ({ id: `t${i}`, name: `Tool_${i}`, input: {} }))));
    ring.push(msg([{ id: "x", name: "Bad name `rm -rf`\n" + "z".repeat(500), input: {} }]));
    const note = crashNote(ring);
    expect(note.length).toBeLessThanOrEqual(NOTE_MAX_CHARS);
    expect(note).toContain(`and ${13 - NOTE_MAX_TOOLS} more`);
    expect(note).not.toContain("`");
    expect(note).not.toContain("\n");
  });
});
