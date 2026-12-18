import { describe, expect, test } from "bun:test";
import { setPrivacy } from "../src/server/privacy.state.ts";
import { TELEGRAM_DEFAULTS } from "../src/telegram/telegram.config.ts";
import { createNotifier } from "../src/telegram/telegram.notify.ts";
import type { OutItem, TelegramSettings } from "../src/telegram/telegram.types.ts";
import type { SleepEvent } from "../src/policy/sleep.events.ts";
import { SLEEP_NO_END } from "../src/policy/policy.sleep.constants.ts";

// The one `sleep` host event as a Telegram notice: a manager's change is urgent, the owner's own is a quiet summary line.

function setup(o: { settings?: Partial<TelegramSettings>; quiet?: boolean } = {}) {
  const sent: OutItem[] = [];
  const n = createNotifier({
    push: (i) => (sent.push(i), true), issue: () => "n", settings: () => ({ ...TELEGRAM_DEFAULTS, ...o.settings }), afk: () => false,
    watching: () => true, nameOf: (id) => `chat-${id}`, inQuiet: () => o.quiet ?? false, now: () => 1_000_000,
  });
  return { n, sent };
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
