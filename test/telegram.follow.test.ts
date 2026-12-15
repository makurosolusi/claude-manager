import { describe, expect, test } from "bun:test";
import type { HostEvent } from "../src/host/host.types.ts";
import { chatRefOf, createFollow, FOLLOW_WINDOW_MS, originFor, readFollow, turnOriginFor } from "../src/telegram/telegram.follow.ts";
import { createRelay, MORE_HINT, MORE_STILL, SUBSTANTIAL_MIN, turnReply } from "../src/telegram/telegram.relay.ts";
import { MD_MARK } from "../src/telegram/telegram.text.ts";
import type { OutItem } from "../src/telegram/telegram.types.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();

const CHAT = 4242; // test-only chat id
const NOTIFY = "<task-notification><task-id>t1</task-id><status>completed</status></task-notification>";
const LABELLED = "[claude-manager] Message from the owner via Telegram: …\nanalyse this repo";

/** A relay with the real follow state over a temp HOME and a manual clock; `clock` is shared by a restarted relay. */
function setup(clock = { now: 1_000_000 }) {
  const sent: OutItem[] = [];
  const follow = createFollow({ now: () => clock.now, redact: (t) => t.replace(/sk-\w+/g, "***"), chatRef: () => chatRefOf(CHAT), log: () => undefined });
  const relay = createRelay({
    push: (i) => void sent.push({ ...i, text: i.text.startsWith(MD_MARK) ? i.text.slice(MD_MARK.length) : i.text }),
    nameOf: (id) => `chat-${id}`, chatId: () => CHAT, follow, setTimer: () => undefined, clearTimer: () => undefined,
  });
  /** An owner message from Telegram: injected, tracked and answered in its own turn. */
  const telegram = (uuid: string, answer: string) => {
    relay.track("a", uuid);
    follow.start("a", "analyse this repo, sk-secret123");
    relay.onEvent(user("a", uuid, LABELLED));
    clock.now += 1_000;
    relay.onEvent(message("a", answer));
    relay.onEvent(turnEnd("a", uuid));
  };
  /** A turn the manager starts by itself (a worker's completion notification), with these messages. */
  const selfTurn = (...msgs: string[]) => {
    relay.onEvent(user("a", crypto.randomUUID(), NOTIFY));
    for (const m of msgs) relay.onEvent(message("a", m));
    relay.onEvent(turnEnd("a", null));
  };
  return { clock, sent, follow, relay, telegram, selfTurn, texts: () => sent.map((s) => s.text) };
}
const ev = (managerId: string, e: unknown): HostEvent => ({ type: "ev", managerId, ev: e });
const user = (id: string, uuid: string, text: string) => ev(id, { type: "user", uuid, text });
const message = (id: string, text: string) => ev(id, { type: "message", msgId: "m", text, toolUses: [] });
const turnEnd = (id: string, uuid: string | null) => ev(id, { type: "turn_end", subtype: "success", isError: false, costUsd: 0, durationMs: 1, terminalReason: null, userMessageUuid: uuid });
const CONCLUSION = `Kesimpulan: browser-use fits this repo. ${"Details of the analysis. ".repeat(12)}`;
const SECOND = `The export job finished: all green. ${"What changed in the export. ".repeat(10)}`;

describe("telegram follow-up thread", () => {
  test("a promised result written in a self-started turn after a worker completes reaches the same chat", () => {
    const s = setup();
    s.telegram("u1", "Analisa sedang berjalan. Kesimpulan saya kirim begitu selesai.");
    s.clock.now += 60_000;
    s.selfTurn(CONCLUSION);
    expect(s.texts()).toEqual(["Analisa sedang berjalan. Kesimpulan saya kirim begitu selesai.", CONCLUSION.trim()]);
    expect(s.sent[1]).toMatchObject({ kind: "other", urgent: false });
  });

  test("nothing is sent after the window, or after the owner writes from the dashboard", () => {
    const late = setup();
    late.telegram("u1", "on it");
    late.clock.now += FOLLOW_WINDOW_MS + 1;
    late.selfTurn(CONCLUSION);
    expect(late.texts()).toEqual(["on it"]);

    const taken = setup();
    taken.telegram("u1", "on it");
    taken.relay.onEvent(user("a", "u2", "let me look at this myself")); // typed in the dashboard: no host mark
    taken.relay.onEvent(message("a", "sure, here it is"));
    taken.relay.onEvent(turnEnd("a", "u2"));
    taken.selfTurn(CONCLUSION);
    expect(taken.texts()).toEqual(["on it"]);
    expect(taken.follow.active("a")).toBe(false);
  });

  test("quiet: no empty, no-content, status or repeated follow-ups and no failed turns; a short real answer still goes", () => {
    const s = setup();
    s.telegram("u1", "on it");
    s.selfTurn();
    s.selfTurn("Nothing to report.");
    s.selfTurn("On  it");
    s.selfTurn(CONCLUSION);
    s.selfTurn(CONCLUSION);
    s.relay.onEvent(user("a", "n1", NOTIFY));
    s.relay.onEvent(message("a", "half way"));
    s.relay.onEvent(ev("a", { type: "turn_end", subtype: "error_during_execution", isError: true, costUsd: 0, durationMs: 1, terminalReason: null, userMessageUuid: null }));
    s.selfTurn("Done: claude-manager [verified]\nDebt: 31 unpushed commits, 31 unreleased changes\nNext: stable sidebar order + drag (coder)");
    s.selfTurn("Done.");
    expect(s.texts()).toEqual(["on it", CONCLUSION.trim(), "Done."]);
  });

  test("a stop-hook restatement after the result: the result goes once, with the restatement when it adds something", () => {
    const short = "[unverified r-a1] Kesimpulan: browser-use fits.";
    expect(turnReply([CONCLUSION, short])).toBe(`${CONCLUSION}\n\n${short}`);
    expect(turnReply([CONCLUSION, "Details of the analysis."])).toBe(CONCLUSION); // already in the result
    expect(turnReply(["first draft", "final answer"])).toBe("final answer"); // no substantial result: the last message
    expect(turnReply(["x".repeat(SUBSTANTIAL_MIN), "y".repeat(SUBSTANTIAL_MIN)])).toBe("y".repeat(SUBSTANTIAL_MIN)); // a real new answer

    const s = setup();
    s.telegram("u1", "on it");
    s.selfTurn(CONCLUSION, short);
    s.selfTurn(short); // the next turn only restates: never twice
    expect(s.texts()).toEqual(["on it", `${CONCLUSION.trim()}\n\n${short}`]);
  });

  test("what was sent survives a host restart: a restarted relay does not send it again", () => {
    const s = setup();
    s.telegram("u1", "on it");
    s.selfTurn(CONCLUSION);
    const again = setup(s.clock); // a new host over the same follow.json
    again.selfTurn(CONCLUSION);
    again.selfTurn(SECOND);
    expect(again.texts()).toEqual([SECOND.trim()]);
  });

  test("a follow-up keeps an unread /more rest: it goes whole with a pointer, and /more still serves the rest", () => {
    const s = setup();
    const long = `${"a".repeat(1000)}\n\n${"b".repeat(1000)}\n\n${"c".repeat(1000)}`;
    s.telegram("u1", long);
    expect(s.texts()[0]!.endsWith(MORE_HINT)).toBe(true);
    s.selfTurn(SECOND);
    expect(s.texts()[1]).toBe(`${SECOND.trim()}${MORE_STILL}`);
    expect(s.relay.more()).toBe(true);
    expect(s.texts()[2]!.startsWith("b")).toBe(true);
  });

  test("the follow file keeps redacted exchanges and the Telegram turn; origins follow the window and the turn", () => {
    const s = setup();
    const before = s.clock.now;
    s.telegram("u1", "on it");
    const doc = readFollow();
    expect(doc.a!.chatRef).toBe(chatRefOf(CHAT));
    expect(JSON.stringify(doc)).not.toContain(String(CHAT));
    expect(doc.a!.exchanges.map((x) => [x.from, x.text])).toEqual([["owner", "analyse this repo, ***"], ["manager", "on it"]]);
    expect(doc.a!.turns).toEqual([{ from: before, to: before + 1_000 }]);
    expect(turnOriginFor("a", before + 500)).toEqual({ channel: "telegram", chatRef: chatRefOf(CHAT) });
    expect(turnOriginFor("a", before + 5_000)).toBeNull(); // a later self-started turn: no task origin
    expect(originFor("a", s.clock.now)).toEqual({ channel: "telegram", chatRef: chatRefOf(CHAT) });
    expect(originFor("a", s.clock.now + FOLLOW_WINDOW_MS + 1)).toBeNull();
    expect(originFor("other", s.clock.now)).toBeNull();
  });
});
