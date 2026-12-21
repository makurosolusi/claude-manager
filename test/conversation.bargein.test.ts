import { describe, expect, test } from "bun:test";
import { BARGE, bargeInOf, BARGE_KEY, createBargeIn, echoOf, interruptKey, ownerSpeech, type BargeStep } from "../src/web/lib/conversation.bargein.ts";
import { CONV, thresholdOf, type Hear } from "../src/web/lib/conversation.vad.ts";
import { bargeIn, SPEECH_SETTINGS } from "../src/speech/speech.config.ts";
import { ClipQueue } from "../src/web/lib/voice.queue.ts";
import type { Config } from "../src/config/config.store.ts";

// Talking over a spoken reply (T-877): the voice check, the duck-and-see detector on a fake clock, the echo check of the transcript, the
// interrupt keys and the setting's default.

const LOUD = 0.2, QUIET = 0.002;

/** Feeds `level` every tick from `from` for `ms`; the steps that were not "none", with their time. */
function run(d: ReturnType<typeof createBargeIn>, from: number, ms: number, mic: number | Hear): { t: number; step: BargeStep }[] {
  const out: { t: number; step: BargeStep }[] = [];
  for (let t = from; t < from + ms; t += CONV.TICK_MS) {
    const step = d.feed(mic, 0, null, t);
    if (step !== "none") out.push({ t, step });
  }
  return out;
}

describe("voice check", () => {
  test("without the neural model the mic must be above the stricter level; the reply's level is no gate", () => {
    const level = thresholdOf(null) * BARGE.LEVEL_TIMES;
    expect(ownerSpeech(level, null)).toBe(true);
    expect(ownerSpeech(level * 0.9, null)).toBe(false); // loud enough when idle, not while a reply plays
    expect(ownerSpeech(0.05, 0.02)).toBe(false); // a noisy room raises the bar
    expect(ownerSpeech({ rms: 0.01, prob: BARGE.PROB }, null)).toBe(true);
    expect(ownerSpeech({ rms: 0.5, prob: BARGE.PROB - 0.01 }, null)).toBe(false);
  });
});

describe("duck-and-see detector", () => {
  test("speech ducks after TRIGGER_MS; speech that keeps its level through the duck pauses after CONFIRM_MS", () => {
    const steps = run(createBargeIn(), 0, 2000, LOUD);
    expect(steps[0]).toEqual({ t: BARGE.TRIGGER_MS, step: "duck" });
    expect(steps[1]).toEqual({ t: BARGE.TRIGGER_MS + CONV.TICK_MS + BARGE.CONFIRM_MS, step: "cut" });
  });

  test("a short sound does nothing; a gap shorter than GAP_MS does not break the stretch", () => {
    const d = createBargeIn();
    expect(run(d, 0, BARGE.TRIGGER_MS - CONV.TICK_MS, LOUD)).toEqual([]);
    expect(run(d, BARGE.TRIGGER_MS, BARGE.GAP_MS + 2 * CONV.TICK_MS, QUIET)).toEqual([]);
    expect(d.idle()).toBe(true); // the long gap ended it
    const g = createBargeIn();
    run(g, 0, 150, LOUD);
    run(g, 150, 100, QUIET); // a breath
    expect(run(g, 250, 200, LOUD)).toEqual([{ t: BARGE.TRIGGER_MS, step: "duck" }]);
  });

  test("echo that drops with the duck is not confirmed: the volume comes back", () => {
    const d = createBargeIn();
    expect(run(d, 0, BARGE.TRIGGER_MS + CONV.TICK_MS, { rms: 0.05, prob: 0.9 })).toEqual([{ t: BARGE.TRIGGER_MS, step: "duck" }]);
    const ducked = { rms: 0.05 * BARGE.DUCK, prob: 0.9 }; // still called speech, at a fifth of its level
    const from = BARGE.TRIGGER_MS + CONV.TICK_MS;
    expect(run(d, from, BARGE.GIVE_UP_MS, ducked)).toEqual([{ t: BARGE.TRIGGER_MS + BARGE.GIVE_UP_MS, step: "restore" }]);
  });

  test("a voice whose level stays at DROP of its level before the duck is confirmed", () => {
    const d = createBargeIn();
    run(d, 0, BARGE.TRIGGER_MS + CONV.TICK_MS, { rms: 0.05, prob: 0.9 });
    const held = { rms: 0.05 * BARGE.DROP * 1.01, prob: 0.9 }; // just above DROP (exactly at it is lost to rounding of the mean)
    const from = BARGE.TRIGGER_MS + CONV.TICK_MS;
    expect(run(d, from, BARGE.GIVE_UP_MS, held)[0]).toEqual({ t: from + BARGE.CONFIRM_MS, step: "cut" });
  });

  test("no confirmation within GIVE_UP_MS restores the volume, and it can trigger again", () => {
    const d = createBargeIn();
    expect(run(d, 0, BARGE.TRIGGER_MS + CONV.TICK_MS, LOUD)).toEqual([{ t: BARGE.TRIGGER_MS, step: "duck" }]);
    const quiet = run(d, BARGE.TRIGGER_MS + CONV.TICK_MS, BARGE.GIVE_UP_MS, QUIET);
    expect(quiet).toEqual([{ t: BARGE.TRIGGER_MS + BARGE.GIVE_UP_MS, step: "restore" }]);
    expect(d.idle()).toBe(true);
    expect(run(d, 5000, BARGE.TRIGGER_MS + CONV.TICK_MS, LOUD).map((s) => s.step)).toEqual(["duck"]);
  });
});

describe("echo check", () => {
  const spoken = "The build passed and the release is ready to go out today.";
  test("a transcript that is mostly the spoken words is echo", () => {
    expect(echoOf("the release is ready to go", spoken)).toBe(true);
    expect(echoOf("The build passed.", spoken)).toBe(true);
  });
  test("the owner's own words are not", () => {
    expect(echoOf("tunggu, jangan rilis dulu", spoken)).toBe(false);
    expect(echoOf("wait stop the release", spoken)).toBe(false);
    expect(echoOf("", spoken)).toBe(false);
    expect(echoOf("anything", "")).toBe(false);
  });
});

describe("interrupt keys", () => {
  const key = (k: string, more: Partial<KeyboardEvent> = {}) => ({ key: k, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, isComposing: false, ...more });
  const el = (match: boolean) => ({ closest: () => (match ? {} : null) }) as unknown as EventTarget;
  test("Esc anywhere, Space outside text fields and buttons", () => {
    expect(interruptKey(key("Escape"), el(true))).toBe(true);
    expect(interruptKey(key(" "), el(false))).toBe(true);
    expect(interruptKey(key(" "), null)).toBe(true);
    expect(interruptKey(key(" "), el(true))).toBe(false); // typing a space in the composer
    expect(interruptKey(key(" ", { ctrlKey: true }), el(false))).toBe(false);
    expect(interruptKey(key(" ", { isComposing: true }), el(false))).toBe(false);
    expect(interruptKey(key("Enter"), el(false))).toBe(false);
  });
});

describe("setting", () => {
  test("Interrupt by talking is on unless saved off", () => {
    expect(bargeInOf([])).toBe(true);
    expect(bargeInOf([{ key: BARGE_KEY, value: true }])).toBe(true);
    expect(bargeInOf([{ key: BARGE_KEY, value: false }])).toBe(false);
    expect(bargeIn({} as Config)).toBe(true);
    expect(bargeIn({ speech: { bargeIn: false } } as Config)).toBe(false);
    const row = SPEECH_SETTINGS.find((s) => s.key === BARGE_KEY);
    expect(row?.default).toBe(true);
    expect(row?.type).toBe("bool");
  });
});

describe("queue cut", () => {
  test("drops what is queued and every later clip or end frame of the cut turn; a new turn plays", () => {
    const q = new ClipQueue();
    q.push({ id: "a0", managerId: "m", turn: "t1", seq: 0 }, 0);
    q.push({ id: "a1", managerId: "m", turn: "t1", seq: 1 }, 0);
    expect(q.next(0)).toBe("a0");
    q.cut();
    expect(q.stale("a0")).toBe(true);
    expect(q.pending()).toBe(false);
    expect(q.push({ id: "a2", managerId: "m", turn: "t1", seq: 2 }, 0)).toBe(false);
    expect(q.push({ id: "e", managerId: "m", turn: "t1", seq: 3, end: true }, 0)).toBe(false);
    expect(q.push({ id: "b0", managerId: "m", turn: "t2", seq: 0 }, 0)).toBe(true);
    expect(q.next(0)).toBe("b0");
  });
});
