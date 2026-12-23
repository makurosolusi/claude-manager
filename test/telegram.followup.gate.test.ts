import { describe, expect, test } from "bun:test";
import type { HostEvent } from "../src/host/host.types.ts";
import type { Task } from "../src/tasks/tasks.types.ts";
import { TELEGRAM_DEFAULTS } from "../src/telegram/telegram.config.ts";
import { chatRefOf, createFollow } from "../src/telegram/telegram.follow.ts";
import { FOLLOW_UP_DEDUPE_MS, FOLLOW_UP_GAP_MS, isStatusText, withoutRecap, type FollowUpItem } from "../src/telegram/telegram.followup.gate.ts";
import { createNotifier } from "../src/telegram/telegram.notify.ts";
import { createPromises } from "../src/telegram/telegram.promises.ts";
import { createRelay } from "../src/telegram/telegram.relay.ts";
import { MD_MARK } from "../src/telegram/telegram.text.ts";
import type { OutItem } from "../src/telegram/telegram.types.ts";
import { useTempHome } from "./test.home.ts";

// Owner rule 2026-12-15 (the same stale closing card at 22:17, 22:18, 22:21, 22:22 and 22:24): an autonomous follow-up goes
// to Telegram only for an open promise or a finished result; status never; one per manager per FOLLOW_UP_GAP_MS; an
// identical text at most once per chat within FOLLOW_UP_DEDUPE_MS. Held ones survive a restart and count as sent only
// once they went out. Direct replies are not capped.

useTempHome();

const CHAT = 4242; // test-only chat id
/** The screenshot's message. */
const SCREENSHOT = "Done: claude-manager [verified]\nDebt: 31 unpushed commits, 31 unreleased changes\nNext: stable sidebar order + drag (coder)";
const RESULT_A = "Export done: 40 tables, PR #12 merged.";
const RESULT_B = `Kesimpulan: browser-use fits this repo. ${"Details of the analysis. ".repeat(12)}`.trim();
const NOTIFY = "<task-notification><task-id>t1</task-id><status>completed</status></task-notification>";

/** Notifier, relay and follow state as the host wires them, over a persisted state map (telegram.db `tg_state`) and a fake clock. */
function setup(clock = { now: 1_000_000 }, state = new Map<string, string>()) {
  const sent: OutItem[] = [];
  const chatRef = () => chatRefOf(CHAT);
  const follow = createFollow({ now: () => clock.now, redact: (t) => t, chatRef, log: () => undefined });
  const n = createNotifier({
    push: (i) => (sent.push({ ...i, text: i.text.replace(MD_MARK, "") }), true), issue: () => "x", settings: () => TELEGRAM_DEFAULTS,
    afk: () => false, watching: () => true, nameOf: () => "claude-manager", inQuiet: () => false, now: () => clock.now,
    followState: {
      chatRef, load: () => state.get("followUps") ?? null, save: (j) => void state.set("followUps", j), active: (id) => follow.active(id),
      onSent: (i: FollowUpItem) => void (i.keys?.length && follow.sent(i.managerId, i.keys, i.exchange)),
    },
  });
  const relay = createRelay({
    push: (i) => void sent.push({ ...i, text: i.text.replace(MD_MARK, "") }), nameOf: () => "claude-manager", chatId: () => CHAT, follow,
    followUp: (id, text, s) => n.followUp({ managerId: id, text, ...s, window: true }), setTimer: () => undefined, clearTimer: () => undefined,
  });
  const ev = (e: unknown): HostEvent => ({ type: "ev", managerId: "m1", ev: e });
  const end = (uuid: string | null) => ev({ type: "turn_end", subtype: "success", isError: false, costUsd: 0, durationMs: 1, terminalReason: null, userMessageUuid: uuid });
  /** The owner writes on Telegram and gets `answer` in that turn. */
  const ask = (uuid: string, answer: string) => {
    relay.track("m1", uuid);
    follow.start("m1", "how is the export going?");
    relay.onEvent(ev({ type: "user", uuid, text: "[claude-manager] Message from the owner via Telegram: …" }));
    relay.onEvent(ev({ type: "message", msgId: "m", text: answer, toolUses: [] }));
    relay.onEvent(end(uuid));
  };
  /** A turn the manager starts by itself (a worker's completion notification). */
  const selfTurn = (text: string) => {
    relay.onEvent(ev({ type: "user", uuid: crypto.randomUUID(), text: NOTIFY }));
    relay.onEvent(ev({ type: "message", msgId: "m", text, toolUses: [] }));
    relay.onEvent(end(null));
  };
  const tick = () => n.tick(() => null);
  return { clock, state, sent, n, follow, relay, ask, selfTurn, tick, texts: () => sent.map((s) => s.text) };
}

describe("telegram follow-up gate (owner rule 2026-12-15)", () => {
  test("the screenshot's closing card five times sends nothing, as a follow-up or as a manager's own message", () => {
    const s = setup();
    s.ask("u1", "On it.");
    for (let i = 0; i < 5; i++) {
      s.clock.now += FOLLOW_UP_GAP_MS + 60_000; // no cap hides it: the rule does
      s.n.followUp({ managerId: "m1", text: SCREENSHOT });
      s.selfTurn(SCREENSHOT.replace("31", String(31 + i)));
      s.tick();
    }
    expect(s.texts()).toEqual(["On it."]);
  });

  test("status is judged by shape: bullets, bold and Indonesian labels; a real answer starting with Status: is not status", () => {
    expect(isStatusText(SCREENSHOT)).toBe(true);
    expect(isStatusText("- Done: merged the fix\n• Next: release")).toBe(true);
    expect(isStatusText("**Selesai:** fitur ekspor\n**Utang:** 3 commit belum di-push\n**Berikutnya:** rilis")).toBe(true);
    expect(isStatusText("Turn ended: claude-manager, 2 still open [unverified (1)]")).toBe(true);
    expect(isStatusText("[verified r-0a1b2c]")).toBe(true);
    expect(isStatusText("Status: the export finished. All 40 tables moved and PR #12 is merged.")).toBe(false);
    expect(isStatusText("Status: export\nDone: 40 tables\n- Next: release")).toBe(true);
    expect(isStatusText("Done: merged PR #12, the export works.")).toBe(false);
    expect(isStatusText('Done, as the manager promised: T-7 "Send the export result" [unverified]')).toBe(false);
  });

  test("a real result followed by a recap sends the result without the recap", () => {
    expect(withoutRecap(`${RESULT_B}\n\nDone: export\n- Debt: 2 unpushed commits\n- Next: release`)).toBe(RESULT_B);
    expect(withoutRecap(SCREENSHOT)).toBe("");
    const s = setup();
    s.ask("u1", "On it.");
    s.selfTurn(`${RESULT_A}\n\n${SCREENSHOT}`);
    expect(s.texts()).toEqual(["On it.", RESULT_A]);
  });

  test("a short promised answer arrives; a promised task notice sends once", async () => {
    const s = setup();
    s.ask("u1", "I will tell you when the export is done.");
    s.selfTurn(RESULT_A);
    expect(s.texts()).toEqual(["I will tell you when the export is done.", RESULT_A]);

    const p = setup();
    const task = { id: 7, managerId: "m1", title: "Send the export result", status: "done", doneAt: p.clock.now, origin: { channel: "telegram", chatRef: chatRefOf(CHAT) } } as Task; // test-only
    const promises = createPromises({
      call: (async (verb: string) => ({ "tasks.list": { items: [task] }, "tasks.get": { history: [{ kind: "status", ref: null }] } })[verb] ?? { workers: [] }) as Parameters<typeof createPromises>[0]["call"],
      push: (i) => void p.sent.push(i), followUp: (id, text, dedupe, keys) => p.n.followUp({ managerId: id, text, dedupe, keys }),
      follow: p.follow, chatRef: () => chatRefOf(CHAT), now: () => p.clock.now, reminders: async () => [],
      reminded: { seen: () => false, add: () => undefined }, remindAll: () => true,
    });
    p.follow.start("m1", "send me the export result when done");
    await promises.tick();
    await promises.tick();
    p.clock.now += FOLLOW_UP_GAP_MS;
    await promises.tick();
    expect(p.texts()).toEqual(['Done, as the manager promised: T-7 "Send the export result"']);
    expect(p.follow.seen("m1", "task:7")).toBe(true);
  });

  test("two different results each send once: the second waits for the 10-minute slot; a direct reply is never capped", () => {
    const s = setup();
    s.ask("u1", "On it.");
    s.selfTurn(RESULT_A);
    s.selfTurn(RESULT_B); // within the gap: held
    s.ask("u2", "Still running, one result is in."); // the owner's own message: answered at once
    expect(s.texts()).toEqual(["On it.", RESULT_A, "Still running, one result is in."]);
    s.clock.now += FOLLOW_UP_GAP_MS / 2;
    s.tick();
    expect(s.texts()).toHaveLength(3);
    s.clock.now += FOLLOW_UP_GAP_MS / 2;
    s.tick();
    s.tick();
    expect(s.texts()).toEqual(["On it.", RESULT_A, "Still running, one result is in.", RESULT_B]);
  });

  test("a held result counts as sent only once it went out and survives a restart", () => {
    const s = setup();
    s.ask("u1", "On it.");
    s.selfTurn(RESULT_A);
    s.selfTurn(RESULT_B); // held
    expect(s.follow.seen("m1", RESULT_B)).toBe(false);
    const restarted = setup(s.clock, s.state); // a new host over the same telegram.db state and follow.json
    restarted.clock.now += FOLLOW_UP_GAP_MS;
    restarted.tick();
    expect(restarted.texts()).toEqual([RESULT_B]);
    expect(restarted.follow.seen("m1", RESULT_B)).toBe(true);
  });

  test("a held result is dropped when the Telegram thread ended before its slot", () => {
    const ended = setup();
    ended.ask("u1", "On it.");
    ended.selfTurn(RESULT_A);
    ended.selfTurn(RESULT_B); // held
    ended.follow.end("m1"); // the owner took over in the dashboard
    ended.clock.now += FOLLOW_UP_GAP_MS;
    ended.tick();
    expect(ended.texts()).toEqual(["On it.", RESULT_A]);
  });

  test("a worker completion without a promise or a result sends nothing", () => {
    const unasked = setup(); // no Telegram conversation: nothing is followed
    unasked.selfTurn(RESULT_A);
    expect(unasked.texts()).toEqual([]);
    const status = setup();
    status.ask("u1", "On it.");
    const recap = "Worker r-1 finished.\nDone: review fixes\n- Next: merge after the tester";
    expect(isStatusText("Done: review fixes\n- Next: merge after the tester")).toBe(true);
    status.selfTurn("Done: review fixes\n- Next: merge after the tester");
    status.selfTurn("[verified r-0a1b2c]");
    status.selfTurn("Nothing to report.");
    status.clock.now += FOLLOW_UP_GAP_MS;
    status.tick();
    expect(status.texts()).toEqual(["On it."]);
    expect(withoutRecap(recap)).toBe("Worker r-1 finished.");
  });

  test("an identical result within 6 hours sends once, across a restart and with changed counts; after 6 hours it may go again", () => {
    const s = setup();
    s.n.followUp({ managerId: "m1", text: RESULT_A });
    s.clock.now += FOLLOW_UP_GAP_MS + 1;
    s.n.followUp({ managerId: "m1", text: RESULT_A.replace("40", "41") });
    const restarted = setup(s.clock, s.state);
    restarted.clock.now += 5 * 60 * 60_000;
    restarted.n.followUp({ managerId: "m1", text: RESULT_A });
    restarted.tick();
    expect([...s.texts(), ...restarted.texts()]).toEqual([RESULT_A]);
    restarted.clock.now = 1_000_000 + FOLLOW_UP_DEDUPE_MS + 1;
    restarted.n.followUp({ managerId: "m1", text: RESULT_A });
    expect(restarted.texts()).toEqual([RESULT_A]);
  });
});
