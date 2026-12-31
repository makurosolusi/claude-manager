import { describe, expect, test } from "bun:test";
import { BARGE, bargeInOf, BARGE_KEY, createBargeIn, echoOf, interruptKey, loadBargeIn, ownerSpeech, resetBargeIn, saveBargeIn, type BargeStep } from "../src/web/lib/conversation.bargein.ts";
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

/** Feeds `ticks` (one per CONV.TICK_MS from 0) and returns the steps that were not "none". */
function play(d: ReturnType<typeof createBargeIn>, ticks: Hear[]): { t: number; step: BargeStep }[] {
  const out: { t: number; step: BargeStep }[] = [];
  for (const [i, h] of ticks.entries()) {
    const step = d.feed(h, 0, null, i * CONV.TICK_MS);
    if (step !== "none") out.push({ t: i * CONV.TICK_MS, step });
    if (step === "cut") break; // the loop drops the detector then
  }
  return out;
}
const ticks = (s: string): Hear[] => s.trim().split(/\s+/).map((x) => { const [prob, rms] = x.split("/").map(Number); return { prob: prob!, rms: rms! }; });
// "Tunggu sebentar, aku mau…" as the detector reads it (prob/rms every 50 ms): Silero v5 and the 1024-sample RMS on a 48 kHz recording
// of the phrase. The level dips under half its mean between syllables (0.069, 0.009, 0.001) while the probability stays near 1.
const TUNGGU = ticks(`0.52/0.267 0.96/0.242 0.95/0.260 0.95/0.146 0.97/0.298 0.98/0.241 0.99/0.069 1.00/0.062 1.00/0.279 1.00/0.192
  1.00/0.286 1.00/0.236 1.00/0.189 1.00/0.009 1.00/0.218 1.00/0.191 1.00/0.071 1.00/0.104 1.00/0.001 0.98/0.000 0.10/0.000 0.03/0.000
  0.00/0.002 0.00/0.002 0.00/0.002 0.00/0.002 0.00/0.002 0.00/0.002 0.00/0.002 0.00/0.002 0.00/0.002 0.00/0.002 0.00/0.002 0.00/0.002`);

describe("duck-and-see detector", () => {
  test("speech ducks after TRIGGER_MS; speech held through the duck cuts once it adds up to CONFIRM_MS", () => {
    const steps = run(createBargeIn(), 0, 2000, LOUD);
    expect(steps[0]).toEqual({ t: BARGE.TRIGGER_MS, step: "duck" });
    expect(steps[1]).toEqual({ t: BARGE.TRIGGER_MS + BARGE.CONFIRM_MS, step: "cut" });
  });

  test("real speech whose level dips between syllables is cut, not restored (the owner's live failure)", () => {
    const d = createBargeIn();
    const steps = play(d, TUNGGU);
    expect(steps.map((s) => s.step)).toEqual(["duck", "cut"]);
    expect(steps[1]!.t).toBeLessThanOrEqual(BARGE.TRIGGER_MS + 2 * CONV.TICK_MS + BARGE.GIVE_UP_MS);
    expect(d.decision()).toMatchObject({ step: "cut", reason: "sustained speech through the duck", from: CONV.TICK_MS }); // the first reading (0.52) is under PROB
    expect(d.decision()!.speechMs).toBeGreaterThanOrEqual(BARGE.CONFIRM_MS);
  });

  test("speech with gaps between words counts its speech, not one unbroken stretch", () => {
    const word = { rms: 0.05, prob: 0.9 }, gap = { rms: 0.002, prob: 0.1 };
    // 300 ms of speech ducks; then words of 150 ms with 100 ms gaps: CONFIRM_MS of speech adds up within the ducked window.
    const after = Array.from({ length: 14 }, (_, i) => (i % 5 < 3 ? word : gap));
    expect(play(createBargeIn(), [...Array(6).fill(word), ...after]).map((s) => s.step)).toEqual(["duck", "cut"]);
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
    expect(run(d, from, BARGE.GIVE_UP_MS, held)[0]).toEqual({ t: BARGE.TRIGGER_MS + BARGE.CONFIRM_MS, step: "cut" });
  });

  test("a brief cough ducks, then the volume comes back: too little speech after the duck", () => {
    const d = createBargeIn();
    const cough = { rms: 0.1, prob: 0.9 };
    const steps = play(d, [...Array(8).fill(cough), ...Array(20).fill({ rms: QUIET, prob: 0.02 })]); // 400 ms in all, 100 after the duck
    expect(steps.map((s) => s.step)).toEqual(["duck", "restore"]);
    expect(d.decision()).toMatchObject({ step: "restore", reason: "brief: too little speech after the duck", speechMs: 100 });
  });

  test("echo whose speech probability falls with the duck restores the volume", () => {
    const d = createBargeIn();
    let vol = 1;
    const out: BargeStep[] = [];
    for (let t = 0; t < 2000; t += CONV.TICK_MS) {
      const s = d.feed({ rms: 0.05 * vol, prob: vol === 1 ? 0.8 : 0.3 }, 0.1, null, t); // ducked, the model no longer calls it speech
      if (s === "duck") vol = BARGE.DUCK;
      if (s === "restore") vol = 1;
      if (s !== "none") out.push(s);
    }
    expect(out.slice(0, 2)).toEqual(["duck", "restore"]);
    expect(out).not.toContain("cut");
    expect(d.decision()).toMatchObject({ speechMs: 0, meanProb: 0.3, drop: null });
  });

  test("echo whose level falls with the duck, still called speech, restores with the drop as its reason", () => {
    const d = createBargeIn();
    run(d, 0, BARGE.TRIGGER_MS + CONV.TICK_MS, { rms: 0.05, prob: 0.9 });
    run(d, BARGE.TRIGGER_MS + CONV.TICK_MS, BARGE.GIVE_UP_MS, { rms: 0.05 * BARGE.DUCK, prob: 0.9 });
    expect(d.decision()).toMatchObject({ step: "restore", reason: "echo: the level fell with the duck", drop: BARGE.DUCK });
  });

  test("no confirmation within GIVE_UP_MS restores the volume, and it can trigger again", () => {
    const d = createBargeIn();
    expect(run(d, 0, BARGE.TRIGGER_MS + CONV.TICK_MS, LOUD)).toEqual([{ t: BARGE.TRIGGER_MS, step: "duck" }]);
    const quiet = run(d, BARGE.TRIGGER_MS + CONV.TICK_MS, BARGE.GIVE_UP_MS, QUIET);
    expect(quiet).toEqual([{ t: BARGE.TRIGGER_MS + BARGE.GIVE_UP_MS, step: "restore" }]);
    expect(d.idle()).toBe(true);
    expect(run(d, 5000, BARGE.TRIGGER_MS + CONV.TICK_MS, LOUD).map((s) => s.step)).toEqual(["duck"]);
  });

  test("a brief restore says so, with when the sound began and ended", () => {
    const d = createBargeIn();
    run(d, 1000, 400, LOUD);
    run(d, 1400, BARGE.GIVE_UP_MS, QUIET);
    expect(d.decision()).toMatchObject({ step: "restore", brief: true, from: 1000, to: 1350 });
  });

  test("the same unbroken sound only ducks, until AGAIN_MAX_MS", () => {
    BARGE.AGAIN_MAX_MS.forEach((max, i) => {
      const d = createBargeIn(i + 1);
      const steps = run(d, 0, max, LOUD);
      expect(steps.map((s) => s.step)).not.toContain("cut");
      expect(d.decision()).toMatchObject({ step: "restore", reason: "same sound: it paused the reply before", brief: false });
      expect(run(d, max, 1500, LOUD).map((s) => s.step)).toContain("cut");
    });
  });

  test("barred by a tone, a clear voice pauses at once and the tone does not; by a voice, or without the model, nothing does", () => {
    const first = (tone: boolean, mic: number | Hear) => {
      const d = createBargeIn(1, tone);
      run(d, 0, 3_000, { rms: LOUD, prob: 0.8 }); // the sound goes on
      return run(d, 3_000, 2_000, mic).map((s) => s.step);
    };
    const his = { rms: LOUD, prob: 0.97 };
    expect(first(true, his)).toContain("cut");
    expect(first(true, { rms: LOUD, prob: 0.8 })).not.toContain("cut");
    expect(first(false, his)).not.toContain("cut");
    expect(first(true, LOUD)).not.toContain("cut");
  });

  test("his own sentence gets through a barred sound after 30 s at most, or 5 s of quiet", () => {
    const barred = run(createBargeIn(BARGE.AGAIN_MAX_MS.length), 0, 32_000, LOUD);
    expect(barred.map((s) => s.step)).toContain("cut");
    const d = createBargeIn(BARGE.AGAIN_QUIET_MS.length);
    run(d, 0, 500, LOUD);
    run(d, 500, 5_000, QUIET);
    expect(run(d, 5_500, 700, LOUD).map((s) => s.step)).toContain("cut");
  });

  test("after AGAIN_QUIET_MS of quiet a sound is a new one and cuts; a shorter gap is still the same sound", () => {
    const after = (gap: number, bar: number) => {
      const d = createBargeIn(bar);
      run(d, 0, 500, LOUD);
      run(d, 500, gap, QUIET);
      return run(d, 500 + gap, 700, LOUD).map((s) => s.step);
    };
    BARGE.AGAIN_QUIET_MS.forEach((ms, i) => {
      expect(after(ms, i + 1)).toContain("cut");
      expect(after(ms / 2, i + 1)).not.toContain("cut");
    });
  });

  test("speech that ended before the duck is a short word, also while the same sound is barred; a click or a level alone is not", () => {
    const word = [0.28, 0.91, 0.98, 0.98, 0.5].map((prob) => ({ rms: 0.1, prob }));
    const after = Array(6).fill({ rms: QUIET, prob: 0.02 });
    for (const bar of [0, 1]) {
      const d = createBargeIn(bar);
      expect(play(d, [...word, ...after]).map((s) => s.step)).toEqual(["short"]);
      expect(d.decision()).toMatchObject({ step: "short", brief: true, clear: 100 });
      expect(d.idle()).toBe(true);
    }
    expect(play(createBargeIn(), [{ rms: 0.1, prob: 0.02 }, { rms: 0.1, prob: 0.9 }, ...after])).toEqual([]);
    expect(play(createBargeIn(), [LOUD, LOUD, LOUD, ...Array(6).fill(QUIET)])).toEqual([]);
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

describe("reading the setting", () => {
  /** Runs `fn` with GET answered by `answer`; the number of requests made. */
  async function withFetch(answer: () => Promise<Response>, fn: () => Promise<void>): Promise<number> {
    const real = globalThis.fetch, warn = console.warn;
    let asked = 0;
    globalThis.fetch = ((url: string) => {
      if (url === "/api/session") return Promise.resolve(Response.json({ token: "tok" }));
      asked++;
      return answer();
    }) as typeof fetch;
    console.warn = () => {};
    resetBargeIn();
    try { await fn(); } finally { globalThis.fetch = real; console.warn = warn; resetBargeIn(); }
    return asked;
  }
  const off = () => Response.json({ settings: [{ key: BARGE_KEY, value: false }] });

  test("a saved value is known at once, with no request", async () => {
    const asked = await withFetch(async () => off(), async () => {
      saveBargeIn(true);
      expect(await loadBargeIn()).toBe(true);
    });
    expect(asked).toBe(0);
  });
  test("an answer that was on its way does not replace a value saved meanwhile", async () => {
    await withFetch(async () => off(), async () => {
      const reading = loadBargeIn();
      saveBargeIn(true);
      expect(await reading).toBe(true);
      expect(await loadBargeIn()).toBe(true);
    });
  });
  test("unreadable and never read: on", async () => {
    await withFetch(async () => new Response("{}", { status: 500 }), async () => {
      expect(await loadBargeIn(1000)).toBe(true);
    });
  });
  const on = () => Response.json({ settings: [] });
  const broken = () => new Response("{}", { status: 500 });
  /** Two reads at once; `order` answers them: [which request, with what]. */
  async function race(order: [0 | 1, () => Response][]): Promise<boolean> {
    const answers: ((r: Response) => void)[] = [];
    let known = true;
    await withFetch(() => new Promise<Response>((res) => { answers.push(res); }), async () => {
      const reads = [loadBargeIn(1000), loadBargeIn(1000)];
      for (let i = 0; i < 20 && answers.length < 2; i++) await new Promise((res) => setImmediate(res));
      for (const [which, answer] of order) { answers[which]!(answer()); await reads[which]; }
      known = await loadBargeIn(1000);
    });
    return known;
  }
  test("a failed read never replaces a good answer, in either order", async () => {
    expect(await race([[1, off], [0, broken]])).toBe(false);
    expect(await race([[0, broken], [1, off]])).toBe(false);
    expect(await race([[1, broken], [0, off]])).toBe(false);
  });
  test("the later request wins, in either order", async () => {
    expect(await race([[0, on], [1, off]])).toBe(false);
    expect(await race([[1, off], [0, on]])).toBe(false);
  });
  test("a read that fails after a good answer keeps it", async () => {
    let fail = false;
    await withFetch(async () => (fail ? broken() : off()), async () => {
      expect(await loadBargeIn(1000)).toBe(false);
      fail = true;
      expect(await loadBargeIn(20_000)).toBe(false);
    });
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
