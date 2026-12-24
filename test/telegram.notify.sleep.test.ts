import { describe, expect, test } from "bun:test";
import { setPrivacy } from "../src/server/privacy.state.ts";
import { TELEGRAM_DEFAULTS } from "../src/telegram/telegram.config.ts";
import { createNotifier } from "../src/telegram/telegram.notify.ts";
import type { OutItem, TelegramSettings } from "../src/telegram/telegram.types.ts";
import type { SleepEvent } from "../src/policy/sleep.events.ts";
import { SLEEP_NO_END } from "../src/policy/policy.sleep.constants.ts";

// The one `sleep` host event as a Telegram notice: a manager's change is urgent, the owner's own is a quiet summary line.

function setup(o: { settings?: Partial<TelegramSettings>; quiet?: boolean; asleep?: boolean } = {}) {
  const sent: OutItem[] = [];
  const state = { asleep: o.asleep ?? false, quiet: o.quiet ?? false };
  const n = createNotifier({
    push: (i) => (sent.push(i), true), issue: () => "n", settings: () => ({ ...TELEGRAM_DEFAULTS, ...o.settings }), afk: () => false,
    watching: () => true, nameOf: (id) => `chat-${id}`, inQuiet: () => state.quiet, sleeping: () => state.asleep, now: () => 1_000_000,
  });
  return { n, sent, state };
}
const ev = (p: Partial<SleepEvent> = {}): SleepEvent => ({ id: "e1", at: "2026-12-18T22:00:00.000Z", action: "on", by: "manager:m1", reason: "night work", until: "2026-12-19T06:00:00.000Z", scope: "managers", ...p });

describe("sleep notice", () => {
  test("a manager's change names the manager, the end and the reason, urgent, deduped by event id, even while the owner watches", () => {
    const { n, sent } = setup();
    n.onEvent({ type: "sleep", event: ev() });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: "summary", urgent: true, dedupe: "sleep:e1" });
    expect(sent[0]!.text).toMatch(/^Manager chat-m1 turned sleep mode on until \d\d:\d\d\.\nReason: night work$/);
  });

  test("quiet hours do not hold a manager's change; they hold the owner's own", () => {
    const { n, sent } = setup({ quiet: true });
    n.onEvent({ type: "sleep", event: ev() });
    n.onEvent({ type: "sleep", event: ev({ id: "e2", by: "cli", reason: "" }) });
    expect(sent.map((s) => s.dedupe)).toEqual(["sleep:e1"]);
  });

  test("off, extend and an end-less sleep read right; the owner is 'You'", () => {
    const { n, sent } = setup();
    n.onEvent({ type: "sleep", event: ev({ id: "a", action: "off", until: undefined }) });
    n.onEvent({ type: "sleep", event: ev({ id: "b", action: "extend", by: "dashboard", reason: "" }) });
    n.onEvent({ type: "sleep", event: ev({ id: "c", by: "cli", until: SLEEP_NO_END, reason: "" }) });
    expect(sent.map((s) => s.text)).toEqual([
      "Manager chat-m1 turned sleep mode off.\nReason: night work",
      expect.stringMatching(/^You extended sleep mode until \d\d:\d\d\.$/),
      "You turned sleep mode on until you wake it.",
    ]);
  });

  test("a sleep that ended by its timer is told as an ended sleep, not as something 'You' turned off", () => {
    const { n, sent } = setup();
    n.onEvent({ type: "sleep", event: ev({ id: "t1", action: "expire", by: "auto", reason: "" }) });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: "summary", urgent: false, dedupe: "sleep:t1" });
    expect(sent[0]!.text).toMatch(/^Sleep mode ended at \d\d:\d\d\.$/);
  });

  test("paths in a manager's reason are masked like the dashboard does", () => {
    const { n, sent } = setup();
    setPrivacy(true);
    try {
      n.onEvent({ type: "sleep", event: ev({ reason: "building /Users/someone/secret-project/app" }) });
    } finally {
      setPrivacy(false);
    }
    expect(sent[0]!.text).not.toContain("/Users/someone");
  });

  test("Telegram switched off, or the summary kind off, sends nothing quietly", () => {
    for (const settings of [{ enabled: false }, { kinds: ["done" as const] }]) {
      const { n, sent } = setup({ settings });
      n.onEvent({ type: "sleep", event: ev() });
      expect(sent).toEqual([]);
    }
  });
});

describe("a friend's message waiting for review", () => {
  const FROM = 'linked device #A1B2 named "budi", manager x';
  const msg = (id: string, text = "can you look at the build?") => ({ id: `A1B2:${id}`, from: FROM, to: "kambing", text });

  test("goes out at once as an unverified question notice, one line, deduped per message", () => {
    const { n, sent } = setup();
    n.onMessageWaiting(msg("m1", "line one\n\nline two"));
    expect(sent).toEqual([{ kind: "questions", urgent: false, dedupe: "peers:A1B2:m1", text: `[from outside, unverified] ${FROM} → kambing: line one line two Open Inbox to answer.`, why: "ask" }]);
  });

  test("says why it needs the owner; an answer that turns out to be a request is told again", () => {
    const { n, sent } = setup();
    for (const kind of ["answer", "request", "unanswered"] as const) n.onMessageWaiting({ ...msg("m1", "hi"), kind });
    expect(sent.map((s) => s.text.split("kambing: ")[1])).toEqual(["hi Open Inbox to answer.", "hi It needs your yes or no. Open Inbox to answer.", "hi No automatic reply was sent. Open Inbox to answer."]);
    expect(sent.map((s) => s.dedupe)).toEqual(["peers:A1B2:m1", "peers:A1B2:m1:request", "peers:A1B2:m1"]);
  });

  test("a long message is cut to a preview", () => {
    const { n, sent } = setup();
    n.onMessageWaiting(msg("m2", "x".repeat(500)));
    expect(sent[0]!.text).toContain(`${"x".repeat(199)}…`);
    expect(sent[0]!.text).not.toContain("x".repeat(200));
  });

  test("during sleep mode nothing is sent; the notices go out in one digest when sleep ends", () => {
    const { n, sent, state } = setup({ asleep: true });
    n.onMessageWaiting(msg("m1"));
    n.onMessageWaiting(msg("m2", "second"));
    n.tick(() => null);
    expect(sent).toEqual([]);
    state.asleep = false;
    n.tick(() => null);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: "summary", urgent: true });
    expect(sent[0]!.text).toBe(`While you slept:\n• [from outside, unverified] ${FROM} → kambing: can you look at the build? Open Inbox to answer.\n• [from outside, unverified] ${FROM} → kambing: second Open Inbox to answer.`);
    n.tick(() => null);
    expect(sent).toHaveLength(1); // the digest goes once
  });

  test("quiet hours hold it too, under the quiet-hours digest", () => {
    const { n, sent, state } = setup({ quiet: true });
    n.tick(() => null);
    n.onMessageWaiting(msg("m1"));
    expect(sent).toEqual([]);
    state.quiet = false;
    n.tick(() => null);
    expect(sent[0]!.text).toStartWith("While quiet hours were on:\n• [from outside, unverified]");
  });

  test("an emoji at the cut is kept whole: the preview counts code points", () => {
    const { n, sent } = setup();
    n.onMessageWaiting(msg("m3", `${"a".repeat(198)}😀😀tail`));
    expect(sent[0]!.text).toContain(`${"a".repeat(198)}😀… Open Inbox to answer.`);
    expect(sent[0]!.text).not.toContain("\ud83d…");
  });

  test("with the summary kind off the sleep digest still goes out, as a question notice", () => {
    const { n, sent, state } = setup({ settings: { kinds: ["questions"] }, asleep: true });
    n.onMessageWaiting(msg("m1"));
    n.tick(() => null);
    state.asleep = false;
    n.tick(() => null);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ kind: "questions", urgent: true });
    expect(sent[0]!.text).toStartWith("While you slept:\n• [from outside, unverified]");
  });

  test("Telegram off or the questions kind off: nothing, now or in the digest", () => {
    for (const settings of [{ enabled: false }, { kinds: ["done" as const, "summary" as const] }]) {
      const { n, sent, state } = setup({ settings, asleep: true });
      n.onMessageWaiting(msg("m1"));
      n.tick(() => null);
      state.asleep = false;
      n.tick(() => null);
      expect(sent).toEqual([]);
    }
  });
});
