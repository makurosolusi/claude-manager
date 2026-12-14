import { describe, expect, test } from "bun:test";
import type { HostEvent, ManagerRecord } from "../src/host/host.types.ts";
import { createRelay, RELAY_ACK_MS, RELAY_ACK_TEXT, RELAY_CUT_NOTE, RELAY_MAX_CHARS, relayText } from "../src/telegram/telegram.relay.ts";
import type { OutItem } from "../src/telegram/telegram.types.ts";

/** A relay with manual timers: `fire(ms)` runs the timers armed with that delay. */
function setup() {
  const sent: OutItem[] = [];
  const timers: { fn: () => void; ms: number; live: boolean }[] = [];
  const relay = createRelay({
    push: (i) => void sent.push(i), nameOf: (id) => `chat-${id}`,
    setTimer: (fn, ms) => { const t = { fn, ms, live: true }; timers.push(t); return t; },
    clearTimer: (h) => void ((h as { live: boolean }).live = false),
  });
  const fire = (ms: number) => timers.filter((t) => t.live && t.ms === ms).forEach((t) => ((t.live = false), t.fn()));
  return { relay, sent, fire };
}
const ev = (managerId: string, e: unknown): HostEvent => ({ type: "ev", managerId, ev: e });
const user = (id: string, uuid: string) => ev(id, { type: "user", uuid, text: "x" });
const message = (id: string, text: string) => ev(id, { type: "message", msgId: "m", text, toolUses: [] });
const turnEnd = (id: string, o: { uuid?: string; isError?: boolean; subtype?: string } = {}) =>
  ev(id, { type: "turn_end", subtype: o.subtype ?? "success", isError: o.isError ?? false, costUsd: 0, durationMs: 1, terminalReason: null, userMessageUuid: o.uuid ?? null });

describe("telegram reply relay (M8)", () => {
  test("sends the last non-empty main-session message of the injected turn; worker lines never go out", () => {
    const { relay, sent } = setup();
    relay.track("a", "u1");
    relay.onEvent(user("a", "u1"));
    relay.onEvent(message("a", "first draft"));
    relay.onEvent(ev("a", { type: "worker", parentToolUseId: "t", kind: "assistant" }));
    relay.onEvent(message("a", "final answer"));
    relay.onEvent(message("a", "   "));
    relay.onEvent(turnEnd("a", { uuid: "u1" }));
    expect(sent).toEqual([{ kind: "other", text: "final answer", urgent: true }]);
    expect(relay.size()).toBe(0);
  });

  test("ignores other managers' messages and turns that are not the tracked one", () => {
    const { relay, sent } = setup();
    relay.track("a", "u1");
    relay.onEvent(message("a", "before the turn started"));
    relay.onEvent(turnEnd("a", { uuid: "other" }));
    relay.onEvent(user("b", "u1"));
    relay.onEvent(message("b", "someone else"));
    expect(sent).toEqual([]);
    relay.onEvent(user("a", "u1"));
    relay.onEvent(message("a", "mine"));
    relay.onEvent(turnEnd("a"));
    expect(sent.map((s) => s.text)).toEqual(["mine"]);
  });

  test("a turn still running after 20 s gets one ack; a finished one gets none", () => {
    const { relay, sent, fire } = setup();
    relay.track("a", "u1");
    fire(RELAY_ACK_MS);
    expect(sent.map((s) => s.text)).toEqual([RELAY_ACK_TEXT]);
    relay.track("a", "u2");
    relay.onEvent(user("a", "u2"));
    relay.onEvent(message("a", "quick"));
    relay.onEvent(turnEnd("a", { uuid: "u2" }));
    fire(RELAY_ACK_MS);
    expect(sent.map((s) => s.text)).toEqual([RELAY_ACK_TEXT, "quick"]);
  });

  test("an error, an interrupt or a stopped manager is reported as a short status", () => {
    const { relay, sent } = setup();
    relay.track("a", "u1");
    relay.onEvent(user("a", "u1"));
    relay.onEvent(turnEnd("a", { uuid: "u1", isError: true, subtype: "error_during_execution" }));
    relay.track("a", "u2");
    relay.onEvent(user("a", "u2"));
    relay.onEvent(message("a", "half done"));
    relay.onEvent(turnEnd("a", { uuid: "u2", subtype: "interrupted" }));
    relay.track("a", "u3");
    relay.onEvent({ type: "status", managerId: "a", status: "exited", manager: {} as ManagerRecord });
    expect(sent.map((s) => s.text)).toEqual([
      "chat-a: the turn ended with an error (error_during_execution). Open the dashboard for details.",
      "chat-a: the turn was interrupted. Last message:\n\nhalf done",
      "chat-a stopped before it answered (exited).",
    ]);
  });

  test("a long reply is cut with a pointer to the dashboard", () => {
    const long = "x".repeat(RELAY_MAX_CHARS + 500);
    const out = relayText(long);
    expect(out.length).toBe(RELAY_MAX_CHARS);
    expect(out.endsWith(RELAY_CUT_NOTE)).toBe(true);
    expect(relayText("  short  ")).toBe("short");
  });

  test("dispose clears every tracked message", () => {
    const { relay, sent, fire } = setup();
    relay.track("a", "u1");
    relay.dispose();
    fire(RELAY_ACK_MS);
    expect(relay.size()).toBe(0);
    expect(sent).toEqual([]);
  });
});
