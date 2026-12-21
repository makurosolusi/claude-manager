import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { CONV, createVad, speechWindows, type Hear, type VadResult } from "../src/web/lib/conversation.vad.ts";
import { BARGE, createBargeIn, ownerSpeech, type BargeStep } from "../src/web/lib/conversation.bargein.ts";
import { cutPcm } from "../src/web/lib/mic.record.ts";
import { createFramer, createProbs, speechProbe } from "../src/web/lib/vad.probe.ts";
import { loadVad, resetVad, vadStatus, vadStatusLine, type SpeechModel } from "../src/web/lib/vad.silero.ts";

// The neural detector's logic (T-886) on fake probability streams: no model, no audio.

const LOUD = 0.2; // a level loud enough for the basic detector
const hearing = (prob: number, rms = LOUD): Hear => ({ rms, prob });

function run(vad: ReturnType<typeof createVad>, from: number, ms: number, h: Hear): { out: VadResult[]; t: number } {
  const out: VadResult[] = [];
  let t = from;
  for (; t < from + ms; t += CONV.TICK_MS) out.push(vad.feed(h, t));
  return { out, t };
}

describe("turns from speech probability", () => {
  test("loud noise with a low speech probability is never speech (the basic detector would hear it)", () => {
    const vad = createVad(0);
    const r = run(vad, 0, 5000, hearing(0.1, 0.5));
    expect(r.out.every((x) => x === "quiet")).toBe(true);
    expect(vad.segments()).toEqual([]);
  });

  test("quiet speech with a high probability starts the turn after SPEECH_START_MS", () => {
    const vad = createVad(0);
    let r = run(vad, 0, CONV.SPEECH_START_MS, hearing(0.9, 0.001));
    expect(r.out).not.toContain("speech");
    r = run(vad, r.t, CONV.TICK_MS, hearing(0.9, 0.001));
    expect(r.out).toEqual(["speech"]);
  });

  test("a click shorter than SPEECH_START_MS does not start a turn", () => {
    const vad = createVad(0);
    let r = run(vad, 0, 150, hearing(0.95));
    r = run(vad, r.t, 1000, hearing(0.05));
    expect(r.out.every((x) => x === "quiet")).toBe(true);
  });

  test("hysteresis: once speaking, a probability between PROB_OFF and PROB_ON keeps it; below PROB_OFF the pause runs and ends the turn", () => {
    const vad = createVad(0);
    let r = run(vad, 0, 500, hearing(0.9));
    r = run(vad, r.t, CONV.END_SILENCE_MS + 500, hearing((CONV.PROB_ON + CONV.PROB_OFF) / 2));
    expect(r.out).not.toContain("end");
    expect(vad.quiet(r.t)).toBe(CONV.TICK_MS);
    const pause = run(vad, r.t, CONV.END_SILENCE_MS + CONV.TICK_MS, hearing(CONV.PROB_OFF - 0.05));
    expect(pause.out.at(-1)).toBe("end");
    expect(pause.out.indexOf("end")).toBe(CONV.END_SILENCE_MS / CONV.TICK_MS - 1);
  });

  test("before speech, a probability between PROB_OFF and PROB_ON does not start it", () => {
    const vad = createVad(0);
    const r = run(vad, 0, 2000, hearing((CONV.PROB_ON + CONV.PROB_OFF) / 2));
    expect(r.out.every((x) => x === "quiet")).toBe(true);
  });

  test("with no probability (the model did not load) the level decides, as before", () => {
    const vad = createVad(0);
    let r = run(vad, 0, 1000, { rms: 0.002, prob: null });
    expect(r.out.every((x) => x === "quiet")).toBe(true);
    r = run(vad, r.t, 1000, { rms: LOUD, prob: null });
    expect(r.out).toContain("speech");
  });
});

describe("speech segments sent with pad", () => {
  const PAD = CONV.TRIM_PAD_MS;

  test("two utterances a second apart are two segments; each is padded, and the silence between is not sent", () => {
    const vad = createVad(0);
    let r = run(vad, 0, 500, hearing(0.05));
    r = run(vad, r.t, 1000, hearing(0.9)); // 500..1450
    r = run(vad, r.t, 1000, hearing(0.05));
    r = run(vad, r.t, 600, hearing(0.9)); // 2500..3050
    r = run(vad, r.t, 1000, hearing(0.05));
    expect(vad.segments()).toEqual([{ from: 500, to: 1450 }, { from: 2500, to: 3050 }]);
    expect(speechWindows(vad.segments(), 0, r.t)).toEqual([{ from: 500 - PAD, to: 1450 + PAD }, { from: 2500 - PAD, to: 3050 + PAD }]);
  });

  test("a gap shorter than SEGMENT_GAP_MS stays one segment; padded windows that overlap merge", () => {
    const vad = createVad(0);
    let r = run(vad, 0, 500, hearing(0.9));
    r = run(vad, r.t, CONV.SEGMENT_GAP_MS - CONV.TICK_MS, hearing(0.05));
    run(vad, r.t, 500, hearing(0.9));
    expect(vad.segments()).toHaveLength(1);
    expect(speechWindows([{ from: 1000, to: 1200 }, { from: 1500, to: 1600 }], 0, 5000)).toEqual([{ from: 1000 - PAD, to: 1600 + PAD }]);
  });

  test("no segment: nothing to send", () => {
    expect(speechWindows([], 0, 5000)).toEqual([]);
  });

  test("the samples inside the windows are joined in order", () => {
    const pcm = Float32Array.from({ length: 10 }, (_, i) => i);
    expect([...cutPcm(pcm, [{ from: 100, to: 300 }, { from: 600, to: 2000 }], 10)]).toEqual([1, 2, 6, 7, 8, 9]);
    expect(cutPcm(pcm, [], 10).length).toBe(0);
  });
});

describe("talking over a reply with speech probability", () => {
  function feed(probs: { prob: number; ms: number; rms?: number }[], play = 0.01): BargeStep[] {
    const d = createBargeIn();
    const out: BargeStep[] = [];
    let t = 0;
    for (const p of probs) for (const end = t + p.ms; t < end; t += CONV.TICK_MS) out.push(d.feed(hearing(p.prob, p.rms ?? LOUD), play, null, t));
    return out;
  }

  test("a probability below BARGE.PROB (echo that sounds a bit like speech) never ducks", () => {
    expect(feed([{ prob: BARGE.PROB - 0.1, ms: 3000 }]).every((s) => s === "none")).toBe(true);
  });

  test("a high probability sustained for TRIGGER_MS ducks, CONFIRM_MS more cuts", () => {
    const out = feed([{ prob: 0.95, ms: 1000 }]);
    expect(out.indexOf("duck")).toBe(BARGE.TRIGGER_MS / CONV.TICK_MS);
    expect(out.indexOf("cut")).toBe((BARGE.TRIGGER_MS + BARGE.CONFIRM_MS) / CONV.TICK_MS + 1); // confirming starts the tick after the duck
  });

  test("a short burst does not duck; a duck with no more speech restores", () => {
    expect(feed([{ prob: 0.95, ms: BARGE.TRIGGER_MS - CONV.TICK_MS }, { prob: 0.05, ms: 2000 }])).not.toContain("duck");
    const out = feed([{ prob: 0.95, ms: BARGE.TRIGGER_MS + CONV.TICK_MS }, { prob: 0.05, ms: 2000 }]);
    expect(out).toContain("duck");
    expect(out).toContain("restore");
    expect(out).not.toContain("cut");
  });

  test("the probability alone decides a voice; the reply's level is no gate (the duck is the echo check)", () => {
    expect(ownerSpeech(hearing(0.99, 0.01), null)).toBe(true);
    expect(ownerSpeech(hearing(BARGE.PROB - 0.01, 0.5), null)).toBe(false);
  });
});

describe("duck-and-see on the mic's own scale (T-877, live talk-over failed)", () => {
  // Measured in a real Chrome page (the conversation's own player, Silero running): the reply leaves for the speakers at RMS 0.1-0.2,
  // while the owner's voice on the mic (gain control off) is about 0.02 with a speech probability near 1. Our echo follows the reply's
  // volume, so it falls with the duck; his voice does not.
  const REPLY = 0.15, ROOM = 0.001, OWNER = 0.02;
  /** `echo` parts are our own reply as the mic hears it: their level follows the duck. */
  function steps(parts: { rms: number; prob: number; ms: number; echo?: boolean }[]): { t: number; step: BargeStep }[] {
    const d = createBargeIn();
    const out: { t: number; step: BargeStep }[] = [];
    let t = 0, vol = 1;
    for (const p of parts) for (const end = t + p.ms; t < end; t += CONV.TICK_MS) {
      const step = d.feed(hearing(p.prob, p.echo ? p.rms * vol : p.rms), REPLY, null, t);
      if (step === "duck") vol = BARGE.DUCK;
      if (step === "restore") vol = 1;
      if (step !== "none") out.push({ t, step });
    }
    return out;
  }

  test("the owner at a real mic level cuts a reply playing at full level within a second", () => {
    const talkAt = 1500;
    const out = steps([{ rms: ROOM, prob: 0.02, ms: talkAt }, { rms: OWNER, prob: 0.99, ms: 2000 }]);
    const cut = out.find((s) => s.step === "cut");
    expect(out[0]?.step).toBe("duck");
    expect(cut).toBeDefined();
    expect(cut!.t - talkAt).toBeLessThanOrEqual(1000);
  });

  test("the reply's own echo, called speech by the model, ducks but falls with the duck: the volume comes back, no cut", () => {
    const echo = REPLY * 0.3; // a weak echo canceller: the reply comes back at 30 % of its level
    const out = steps([{ rms: echo, prob: 0.2, ms: 1500, echo: true }, { rms: echo, prob: 0.9, ms: 3000, echo: true }]);
    expect(out.map((s) => s.step)).not.toContain("cut");
    expect(out.map((s) => s.step).slice(0, 2)).toEqual(["duck", "restore"]);
  });
});

describe("frames for the model", () => {
  test("48 kHz audio becomes 512-sample frames at 16 kHz, averaged", () => {
    const frames: Float32Array[] = [];
    const push = createFramer(48_000, 16_000, 512, (f) => frames.push(f));
    push(new Float32Array(1000).fill(0.3));
    expect(frames).toHaveLength(0);
    push(Float32Array.from({ length: 1000 }, (_, i) => (i % 3 === 0 ? 0.9 : 0)));
    expect(frames).toHaveLength(1);
    expect(frames[0]!.length).toBe(512);
    expect(frames[0]![0]).toBeCloseTo(0.3);
    expect(frames[0]![400]).toBeCloseTo(0.3); // (0.9 + 0 + 0) / 3
  });

  test("the framer works from its source text alone, as the worklet loads it", () => {
    const rebuilt = new Function(`return (${createFramer.toString()});`)() as typeof createFramer;
    const frames: Float32Array[] = [];
    rebuilt(44_100, 16_000, 512, (f) => frames.push(f))(new Float32Array(44_100).fill(-0.25));
    expect(frames).toHaveLength(31); // 16 000 samples a second in frames of 512
    expect(frames[30]![511]).toBeCloseTo(-0.25);
  });

  test("the probability read is the highest since the last read; a model error stops it", async () => {
    let next = [0.2, 0.9, 0.4];
    const model: SpeechModel = { prob: async () => { const p = next.shift(); if (p === undefined) throw new Error("boom"); return p; } };
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const probs = createProbs(model);
      expect(probs.read()).toBeNull();
      for (let i = 0; i < 3; i++) probs.frame(new Float32Array(512));
      await Bun.sleep(0);
      expect(probs.read()).toBe(0.9);
      expect(probs.read()).toBe(0.4); // no new frame: the latest
      next = [];
      probs.frame(new Float32Array(512));
      await Bun.sleep(0);
      expect(probs.read()).toBeNull();
    } finally {
      warn.mockRestore();
      resetVad();
    }
  });
});

describe("falling back to the basic detector", () => {
  afterEach(() => resetVad());

  test("a loader that throws: basic mode with the reason, one warning, and no second try", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    let calls = 0;
    const loader = async () => { calls++; throw new Error("WebAssembly is blocked"); };
    try {
      expect(await loadVad(loader)).toBeNull();
      expect(await loadVad(loader)).toBeNull();
      expect(calls).toBe(1);
      expect(vadStatus()).toEqual({ mode: "basic", reason: "WebAssembly is blocked" });
      expect(vadStatusLine()).toBe("Voice detection: basic (model failed: WebAssembly is blocked)");
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  test("a loader that works: neural mode", async () => {
    const model: SpeechModel = { prob: async () => 0.5 };
    expect(await loadVad(async () => () => model)).not.toBeNull();
    expect(vadStatus()).toEqual({ mode: "neural" });
    expect(vadStatusLine()).toBe("Voice detection: neural (Silero VAD)");
  });

  test("a mic on a context without AudioWorklet reads no probability (the level decides) and says why", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const probe = speechProbe({} as BaseAudioContext, {} as AudioNode, async () => () => ({ prob: async () => 1 }));
      await Bun.sleep(0);
      expect(probe.read()).toBeNull();
      expect(vadStatus()).toEqual({ mode: "basic", reason: "this browser has no AudioWorklet" });
      probe.close();
    } finally {
      warn.mockRestore();
    }
  });
});
