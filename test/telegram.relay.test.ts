import { describe, expect, test } from "bun:test";
import { BROKE_OFF } from "../src/host/connection.goon.ts";
import type { HostEvent, ManagerRecord } from "../src/host/host.types.ts";
import { createRelay, MORE_HINT, RELAY_ACK_MS,RELAY_CUT_NOTE, RELAY_MAX_CHARS, relayText } from "../src/telegram/telegram.relay.ts";
import { MD_MARK } from "../src/telegram/telegram.text.ts";
import type { OutItem } from "../src/telegram/telegram.types.ts";

/** A relay with manual timers: `fire(ms)` runs the timers armed with that delay. */
function setup(chat: { id: number | null } = { id: 42 }) { // test-only chat id
  const sent: OutItem[] = [];
  const marked: boolean[] = []; // which pushed texts are marked for Markdown conversion
  const timers: { fn: () => void; ms: number; live: boolean }[] = [];
  const relay = createRelay({
    push: (i) => void (marked.push(i.text.startsWith(MD_MARK)), sent.push({ ...i, text: i.text.startsWith(MD_MARK) ? i.text.slice(MD_MARK.length) : i.text })),
    nameOf: (id) => `chat-${id}`, chatId: () => chat.id,
    setTimer: (fn, ms) => { const t = { fn, ms, live: true }; timers.push(t); return t; },
    clearTimer: (h) => void ((h as { live: boolean }).live = false),
  });
  const fire = (ms: number) => timers.filter((t) => t.live && t.ms === ms).forEach((t) => ((t.live = false), t.fn()));
  return { relay, sent, marked, fire };
}
const ev = (managerId: string, e: unknown): HostEvent => ({ type: "ev", managerId, ev: e });
const user = (id: string, uuid: string) => ev(id, { type: "user", uuid, text: "x" });
const message = (id: string, text: string) => ev(id, { type: "message", msgId: "m", text, toolUses: [] });
const turnEnd = (id: string, o: { uuid?: string; isError?: boolean; subtype?: string } = {}) =>
  ev(id, { type: "turn_end", subtype: o.subtype ?? "success", isError: o.isError ?? false, costUsd: 0, durationMs: 1, terminalReason: null, userMessageUuid: o.uuid ?? null });

describe("telegram reply relay (M8)", () => {
  describe("a turn that broke off with work done", () => {
    const bash = ev("a", { type: "message", msgId: "m", text: "", toolUses: [{ id: "t", name: "Bash", input: null }] });
    const note = (uuid: string) => ev("a", { type: "user", uuid, text: BROKE_OFF });
    const broke = (uuid: string) => ev("a", { type: "turn_end", subtype: "success", isError: true, costUsd: 0, durationMs: 1, terminalReason: null, userMessageUuid: uuid, error: { text: 'API Error: 529 {"type":"error","error":{"type":"overloaded_error"}}', errors: [] } });
    const first = () => {
      const s = setup();
      s.relay.track("a", "u1", "what now?");
      for (const e of [user("a", "u1"), bash, broke("u1")]) s.relay.onEvent(e);
      return s;
    };

    test("silent, and the answer of the go-on turn answers his message", () => {
      const { relay, sent } = first();
      expect(sent).toEqual([]);
      for (const e of [note("n1"), message("a", "done, here it is"), turnEnd("a", { uuid: "n1" })]) relay.onEvent(e);
      expect(sent.map((s) => s.text)).toEqual(["done, here it is"]);
      expect(relay.size()).toBe(0);
    });

    test("broken again: he hears it did not work, not that it goes on", () => {
      const { relay, sent } = first();
      for (const e of [note("n1"), bash, broke("n1")]) relay.onEvent(e);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.text).toContain("It broke off again");
      expect(sent[0]!.text).not.toContain("goes on by itself, nothing");
    });

    test("Stop before the note went: he hears the chat stopped", () => {
      const { relay, sent } = first();
      relay.onEvent({ type: "status", managerId: "a", status: "suspended", manager: { id: "a", exit: { reason: "owner" } } as unknown as ManagerRecord });
      expect(sent.map((s) => s.text)).toEqual(["chat-a stopped before it answered (suspended)."]);
    });
  });

  test("sends the last non-empty main-session message of the injected turn; worker lines never go out", () => {
    const { relay, sent } = setup();
    relay.track("a", "u1");
    relay.onEvent(user("a", "u1"));
    relay.onEvent(message("a", "first draft"));
    relay.onEvent(ev("a", { type: "worker", parentToolUseId: "t", kind: "assistant" }));
    relay.onEvent(message("a", "final answer"));
    relay.onEvent(message("a", "   "));
    relay.onEvent(turnEnd("a", { uuid: "u1" }));
    expect(sent).toEqual([{ kind: "other", text: "final answer", urgent: true, managerId: "a", why: "answer" }]);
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

  test("a turn still running after 5 s gets one ack; a finished one gets none", () => {
    const { relay, sent, fire } = setup();
    const RELAY_ACK_TEXT = "I am working on an earlier turn; I will answer after this turn.";
    expect(RELAY_ACK_MS).toBe(5_000);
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

  test("machine markers are turned into plain words for the owner", () => {
    expect(relayText("Selesai [unverified r-a14ba54f]", "id")).toBe("Selesai (belum dicek ulang)");
    expect(relayText("Done [unverified r-a14ba54f]", "en")).toBe("Done (not double-checked yet)");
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

  test("only a manager's answer is marked for Markdown; status lines and the ack are shown as written", () => {
    const { relay, marked } = setup();
    relay.track("a", "u1");
    relay.onEvent(user("a", "u1"));
    relay.onEvent(message("a", "**done**"));
    relay.onEvent(turnEnd("a", { uuid: "u1" }));
    relay.track("a", "u2");
    relay.onEvent(user("a", "u2"));
    relay.onEvent(message("a", "**half**"));
    relay.onEvent(turnEnd("a", { uuid: "u2", subtype: "interrupted" }));
    expect(marked).toEqual([true, false]);
  });

  /** A long answer left waiting for /more. */
  function waiting(chat?: { id: number | null }) {
    const s = setup(chat);
    s.relay.track("a", "u1");
    s.relay.onEvent(user("a", "u1"));
    s.relay.onEvent(message("a", `${"a".repeat(1000)}\n\n${"b".repeat(1000)}\n\n${"c".repeat(1000)}`));
    s.relay.onEvent(turnEnd("a", { uuid: "u1" }));
    return s;
  }

  test("/more is dropped by a new turn, an interrupted or failed turn, a stopped manager, and unpairing", () => {
    const fresh = waiting();
    fresh.relay.track("a", "u2");
    expect(fresh.relay.more()).toBe(false);

    for (const end of [{ subtype: "interrupted" }, { isError: true, subtype: "error_during_execution" }]) {
      const s = waiting();
      s.relay.track("a", "u2");
      s.relay.onEvent(user("a", "u2"));
      s.relay.onEvent(turnEnd("a", { uuid: "u2", ...end }));
      expect(s.relay.more()).toBe(false);
    }

    const stopped = waiting();
    stopped.relay.track("a", "u2");
    stopped.relay.onEvent({ type: "status", managerId: "a", status: "exited", manager: {} as ManagerRecord });
    expect(stopped.relay.more()).toBe(false);

    const chat = { id: 42 as number | null };
    const unpaired = waiting(chat);
    chat.id = null;
    expect(unpaired.relay.more()).toBe(false);
    chat.id = 42; // paired again: the old rest is gone for good
    expect(unpaired.relay.more()).toBe(false);

    const other = waiting(chat);
    chat.id = 43; // a different owner chat never gets the previous owner's text
    expect(other.relay.more()).toBe(false);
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
    expect([sent.at(-1)!.text, relay.size()]).toEqual(["done after all", 1]); // work was done: silent, the go-on turn answers it

    const told = sent.length;
    relay.track("a", "u3");
    relay.onEvent(user("a", "u3"));
    relay.onEvent(failEnd("u3", { text: "Prompt is too long", errors: [] }));
    expect([sent.length, relay.size()]).toEqual([told, 2]); // the host repairs the chat and sends it again: nothing to tell him yet
  });

  describe("a message the conversation was too long for", () => {
    const refused = (id: string, uuid: string) => ev(id, { type: "turn_end", subtype: "success", isError: true, costUsd: 0, durationMs: 1, terminalReason: null, userMessageUuid: uuid, error: { text: "Prompt is too long", errors: [] } });
    const status = (id: string, o: { status?: string; next?: "ignore" | "owner" }): HostEvent =>
      ({ type: "status", managerId: id, status: (o.status ?? "waiting") as "waiting", manager: { id, lastError: { class: "context", message: "x", at: "", next: o.next ?? "ignore", retry: null } } as unknown as ManagerRecord });

    test("silent until its answer, also when that comes from the new chat and the old one went to sleep", () => {
      const { relay, sent } = setup();
      relay.track("a", "u1", "what now?");
      relay.onEvent(user("a", "u1"));
      relay.onEvent(message("a", "Prompt is too long"));
      relay.onEvent(refused("a", "u1"));
      relay.onEvent(status("a", {}));
      relay.onEvent(status("a", { status: "suspended" }));
      expect(sent).toEqual([]);
      relay.onEvent(ev("b", { type: "user", uuid: "u2", text: "x", again: ["u1"] }));
      relay.onEvent(message("b", "the answer"));
      relay.onEvent(turnEnd("b", { uuid: "u2" }));
      expect(sent.map((s) => s.text)).toEqual(["the answer"]);
      expect(relay.size()).toBe(0);
    });

    test("he hears once that the host gave up, is asked nothing, and still gets the answer that comes later", () => {
      const { relay, sent } = setup();
      relay.track("a", "u1", "what now?");
      relay.onEvent(user("a", "u1"));
      relay.onEvent(refused("a", "u1"));
      relay.onEvent(status("a", { next: "owner" }));
      relay.onEvent(status("a", { next: "owner" }));
      expect(sent.map((s) => s.text)).toEqual(["chat-a: this chat's memory is full and could not be tidied yet. Your message is kept whole and goes along with the next one."]);
      expect(relay.pending()).toEqual([]); // no "has not answered yet" on top
      relay.onEvent(ev("a", { type: "user", uuid: "u2", text: "x", again: ["u1"] }));
      relay.onEvent(message("a", "the answer"));
      relay.onEvent(turnEnd("a", { uuid: "u2" }));
      expect(sent.at(-1)!.text).toBe("the answer");
    });

    test("after a host restart the refusal read back from the transcript is not sent as the answer", () => {
      const { relay, sent } = setup();
      relay.track("a", "u1", "what now?", { key: "u1", since: Date.now(), asked: true });
      relay.onEvent(user("a", "u1"));
      relay.onEvent(message("a", "(This answer was delayed because the host restarted.)\n\nPrompt is too long"));
      relay.onEvent(turnEnd("a", { uuid: "u1" }));
      expect([sent.length, relay.size()]).toEqual([0, 1]);
    });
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
