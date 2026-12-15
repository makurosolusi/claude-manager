import { describe, expect, test } from "bun:test";
import type { HostEvent, ManagerRecord } from "../src/host/host.types.ts";
import { createRelay, MORE_HINT, RELAY_ACK_MS, RELAY_ACK_TEXT, RELAY_CUT_NOTE, RELAY_MAX_CHARS, relayText } from "../src/telegram/telegram.relay.ts";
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
      "chat-a: the turn failed. Claude Code ended the turn with an error it did not explain (error_during_execution). Open its Details in the dashboard, then send it again.",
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

  test("a reply over the phone size goes out in parts: the first now, the rest on /more, then nothing", () => {
    const { relay, sent } = setup();
    const para = (c: string) => c.repeat(1000);
    relay.track("a", "u1");
    relay.onEvent(user("a", "u1"));
    relay.onEvent(message("a", `${para("a")}\n\n${para("b")}\n\n${para("c")}`));
    relay.onEvent(turnEnd("a", { uuid: "u1" }));
    expect(sent.map((s) => s.text)).toEqual([`${para("a")}\n\n${MORE_HINT}`]);
    expect(relay.more()).toBe(true);
    expect(relay.more()).toBe(true);
    expect(sent.map((s) => s.text.replace(/[a-c]+/, (m) => m[0]!))).toEqual([`a\n\n${MORE_HINT}`, `b\n\n${MORE_HINT}`, "c"]);
    expect(relay.more()).toBe(false);
  });

  test("a failed turn names its cause and next step; a transient one waits for the host's one retry", () => {
    const { relay, sent } = setup();
    const overloaded = { text: 'API Error: 529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}', errors: [] };
    const failEnd = (uuid: string | undefined, error: object) => ev("a", { ...(turnEnd("a", { uuid, isError: true }) as { ev: object }).ev, error });
    relay.track("a", "u1");
    relay.onEvent(user("a", "u1"));
    relay.onEvent(failEnd("u1", overloaded));
    expect(sent.map((s) => s.text)).toEqual(["chat-a: Claude's servers were overloaded (529 overloaded_error). The host sends the turn again once."]);
    expect(relay.size()).toBe(1);
    relay.onEvent(user("a", "resent"));
    relay.onEvent(message("a", "done after all"));
    relay.onEvent(turnEnd("a", { uuid: "resent" }));
    expect(sent.at(-1)!.text).toBe("done after all");
    expect(relay.size()).toBe(0);

    relay.track("a", "u2");
    relay.onEvent(user("a", "u2"));
    relay.onEvent(ev("a", { type: "message", msgId: "m", text: "", toolUses: [{ id: "t", name: "Bash", input: {} }] }));
    relay.onEvent(failEnd("u2", overloaded));
    expect(sent.at(-1)!.text).toContain("chat-a: the turn failed. Claude's servers were overloaded");
    expect(sent.at(-1)!.text).toContain("Not resent automatically: Bash already ran");

    relay.track("a", "u3");
    relay.onEvent(user("a", "u3"));
    relay.onEvent(failEnd("u3", { text: "Prompt is too long", errors: [] }));
    expect(sent.at(-1)!.text).toBe("chat-a: the turn failed. The conversation is too long for the model's context window. Run /compact or start a new chat, then send it again.");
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
