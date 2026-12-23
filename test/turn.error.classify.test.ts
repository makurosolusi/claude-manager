import { describe, expect, test } from "bun:test";
import type { UiEvent } from "../src/host/chat.events.ts";
import { mapLine } from "../src/host/chat.events.ts";
import { classifyTurn, rawOf, sideEffectTools, STDERR_LINES, type TurnFailureInput } from "../src/host/turn.error.classify.ts";

// The pure classifier: each way a turn fails, the next step, and the redacted raw text.

const API = (status: number, type: string) => `API Error: ${status} {"type":"error","error":{"type":"${type}","message":"x"}}`; // test-only
const base = (o: Partial<TurnFailureInput> = {}): TurnFailureInput => ({ result: { subtype: "success", text: "", errors: [], terminalReason: null }, events: [], exit: null, stderr: "", garbled: 0, retried: false, ...o });
const said = (text: string, o: Partial<TurnFailureInput> = {}) => base({ result: { subtype: "success", text, errors: [], terminalReason: null }, ...o });
const bash: UiEvent = { type: "message", msgId: "m", text: "", toolUses: [{ id: "t", name: "Bash", input: {} }] };

describe("classifyTurn", () => {
  test.each<[string, TurnFailureInput, string, string]>([
    ["529", said(API(529, "overloaded_error")), "overloaded", "retried"],
    ["500", said(API(500, "api_error")), "server", "retried"],
    ["timeout", said("API Error: Request timed out."), "timeout", "retried"],
    ["network", said("API Error: Connection error. ECONNRESET"), "network", "retried"],
    ["400", said(API(400, "invalid_request_error")), "api", "owner"],
    ["context", said(API(400, "invalid_request_error") + " prompt is too long: 210000 tokens > 200000 maximum"), "context", "ignore"],
    ["hook", base({ result: { subtype: "error_during_execution", text: "", errors: ["PreToolUse:Bash hook error: blocked"], terminalReason: null } }), "hook", "owner"],
    ["tool", base({ result: { subtype: "error_during_execution", text: "", errors: [], terminalReason: null }, events: [{ type: "tool_result", toolUseId: "t", isError: true, preview: "ENOENT: no such file" }] }), "tool", "owner"],
    ["interrupt", base({ result: { subtype: "error_during_execution", text: "", errors: [], terminalReason: "aborted" } }), "interrupted", "ignore"],
    ["signal", base({ result: null, exit: { code: null, signal: "SIGKILL" } }), "exit", "owner"],
    ["exit 1", base({ result: null, exit: { code: 1, signal: null }, stderr: "x\nfatal: gave up\n" }), "exit", "owner"],
    ["garbage", base({ result: null, exit: { code: 1, signal: null }, garbled: 3 }), "stream", "owner"],
    ["unknown", base({ result: { subtype: "error_during_execution", text: "", errors: [], terminalReason: null } }), "unknown", "owner"],
  ])("%s → %s, next %s", (_n, input, cls, next) => {
    const f = classifyTurn(input);
    expect(f).toMatchObject({ class: cls, next });
    expect(f.retry).toBe(next === "retried");
    expect(f.message.length).toBeGreaterThan(20);
  });

  test("the API status falls back to the last api_retry event", () => {
    expect(classifyTurn(base({ events: [{ type: "retry", attempt: 10, max: 10, delayMs: 0, error: "server_error", status: 503 }] })).class).toBe("server");
  });

  test("no retry after tools with side effects, nor for the retry itself; read-only tools don't count", () => {
    const after = classifyTurn(said(API(529, "overloaded_error"), { events: [bash] }));
    expect(after).toMatchObject({ next: "ignore", retry: false });
    expect(after.message).toContain("goes on by itself");
    // A refused request is not gone on from, with tools or without.
    expect(classifyTurn(said(API(400, "invalid_request_error"), { events: [bash] }))).toMatchObject({ class: "api", next: "owner" });
    expect(classifyTurn(said(API(529, "overloaded_error"), { retried: true }))).toMatchObject({ next: "owner", retry: false });
    expect(classifyTurn(said(API(529, "overloaded_error"), { events: [{ ...bash, toolUses: [{ id: "r", name: "Read", input: {} }] } as UiEvent] })).retry).toBe(true);
    expect(sideEffectTools([bash, { type: "worker", parentToolUseId: "p", kind: "assistant", toolUses: [{ id: "w", name: "Edit" }, { id: "g", name: "Grep" }] }])).toEqual(["Bash", "Edit"]);
  });

  test("a dead child the crash resume restarts says so instead of asking the owner", () => {
    expect(classifyTurn(base({ result: null, exit: { code: 1, signal: null }, resumes: true }))).toMatchObject({ class: "exit", next: "retried", retry: false });
  });
});

describe("rawOf", () => {
  test("redacts secrets, keeps the last stderr lines and the child's exit", () => {
    const stderr = Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n") + "\nANTHROPIC_API_KEY=sk-ant-api03-abcdefghijklmnopqrstuvwxyz\n";
    const raw = rawOf(base({ result: null, exit: { code: 1, signal: null }, stderr }), true);
    expect(raw).toContain("claude child: exit code 1, signal none");
    expect(raw).not.toContain("sk-ant-api03");
    expect(raw).not.toContain("line 0\n");
    expect(raw.split("\n").filter((l) => l.startsWith("line ")).length).toBe(STDERR_LINES - 1);
    expect(rawOf(base(), false)).not.toContain("stderr");
  });
});

describe("the gateway's own failure facts", () => {
  const at = new Date(2026, 11, 15, 7, 13, 20).toISOString(); // 07:13 local time, whatever the zone (test-only)
  const gw = (kind: "stream" | "status" | "network" | "gone", status: number | null = null) => ({ kind, status, type: "t", at });
  const bare = (o: Partial<TurnFailureInput> = {}) => base({ result: { subtype: "error_during_execution", text: "", errors: [], terminalReason: null }, ...o });

  test("a stream failure names the cause, with the gateway and its time, and resends once", () => {
    const f = classifyTurn(bare({ gateway: gw("stream") }));
    expect(f).toMatchObject({ class: "stream", next: "retried", retry: true });
    expect(f.cause).toBe("The provider's answer broke off mid-stream (local gateway, 07:13)");
  });

  test.each<[string, ReturnType<typeof gw>, string]>([
    ["network", gw("network"), "network"],
    ["gone", gw("gone"), "network"],
    ["5xx", gw("status", 502), "server"],
    ["529", gw("status", 529), "overloaded"],
  ])("%s → %s, resent once", (_n, g, cls) => {
    expect(classifyTurn(bare({ gateway: g }))).toMatchObject({ class: cls, retry: true });
  });

  test("a side-effect tool, or the resend itself, means no retry", () => {
    expect(classifyTurn(bare({ gateway: gw("stream"), events: [bash] }))).toMatchObject({ class: "stream", retry: false, next: "ignore" });
    expect(classifyTurn(bare({ gateway: gw("stream"), retried: true }))).toMatchObject({ class: "stream", retry: false });
  });

  test("no evidence, a 4xx fact or a real API status leaves the class alone", () => {
    expect(classifyTurn(bare())).toMatchObject({ class: "unknown", retry: false });
    expect(classifyTurn(bare({ gateway: gw("status", 400) }))).toMatchObject({ class: "unknown", retry: false });
    expect(classifyTurn(said(API(400, "invalid_request_error"), { gateway: gw("stream") }))).toMatchObject({ class: "api", retry: false });
  });
});

describe("the result line carries the error's own words", () => {
  test("is_error results keep result and errors; good ones don't", () => {
    const bad = mapLine({ type: "result", subtype: "error_during_execution", is_error: true, result: "boom", errors: ["e1"] });
    expect(bad).toMatchObject({ type: "turn_end", error: { text: "boom", errors: ["e1"] } });
    expect(mapLine({ type: "result", subtype: "success", is_error: false, result: "fine" })).not.toHaveProperty("error");
  });
});
