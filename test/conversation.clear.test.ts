import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { BARGE, createBargeIn, INTERRUPT_MARK } from "../src/web/lib/conversation.bargein.ts";
import { createConversation, PRESS_MS } from "../src/web/lib/conversation.loop.ts";
import { WRITE_MIN_MS } from "../src/web/lib/conversation.mic.ts";
import { CONV, createVad, phantomThanks, type ConvState, type Hear } from "../src/web/lib/conversation.vad.ts";
import { getHeld, HELD_LEFT_MS, HELD_MS, setHeld } from "../src/web/lib/held.client.ts";
import { LIVE_FALLBACK } from "../src/web/lib/live.fallback.ts";
import { resetLiveOptions } from "../src/web/lib/live.options.ts";
import { loadVad, resetVad } from "../src/web/lib/vad.silero.ts";
import type { VoiceEvent } from "../src/web/lib/voice.browser.ts";
import { resetSpeechStop } from "../src/web/lib/voice.stop.ts";
import type { QuickCall, QuickOut } from "../src/voice/quick.types.ts";
import { advance, clip, Ctx, deliver, devicesChange, fx, LOUD, M, openMic, QUIET, recording, useConversationFakes } from "./conversation.harness.ts";
// [ms, speech probability] of each 32 ms frame: two macOS tones and three spoken words (word1 "Terima kasih.", word2 "Ya.", word3 "Sampai
// mana?"), as the page's own detector heard them in a silent room, two runs each; probabilities cut to two decimals.
import heardSeries from "./voice.series.fixture.json";

type Series = number[][];
const SERIES: Record<string, Series[]> = heardSeries;
const runsOf = (...ids: string[]): [string, Series][] => ids.flatMap((id) => SERIES[id]!.map((s, i): [string, Series] => [`${id} ${i + 1}`, s]));
const TONES = runsOf("Reflection", "Submarine");
const PHASES = [0, 13, 27, 41]; // where the sound begins between two readings

/** The series as the detector's readings: the highest probability since the last one, one every TICK_MS. */
function readings(series: Series, phase: number): Hear[] {
  const out: Hear[] = [];
  let last = 0.02;
  for (let t = 0; t <= series.at(-1)![0]! + phase + CONV.TICK_MS; t += CONV.TICK_MS) {
    const now = series.filter(([at]) => at! + phase > t - CONV.TICK_MS && at! + phase <= t).map(([, p]) => p!);
    if (now.length) last = Math.max(...now);
    out.push({ rms: LOUD, prob: last });
  }
  return out;
}

describe("clear voice", () => {
  test.each(TONES)("%s has none", (_, series) => {
    for (const phase of PHASES) {
      const vad = createVad(0);
      readings(series, phase).forEach((h, i) => vad.feed(h, i * CONV.TICK_MS));
      expect(vad.clear()).toBe(0);
    }
  });

  test.each(runsOf("word1", "word2", "word3"))("%s begins speech, with enough to count", (id, series) => {
    for (const phase of PHASES) {
      const vad = createVad(0);
      const steps = readings(series, phase).map((h, i) => vad.feed(h, i * CONV.TICK_MS));
      expect(steps).toContain("speech");
      expect(vad.clear()!).toBeGreaterThanOrEqual(CONV.CLEAR_MS);
      if (id.startsWith("word1")) expect(phantomThanks("Terima kasih.", vad.clear(), true)).toBe(false); // sent by hand
    }
  });

  test("a reading counts the time since the last one, at most two ticks; a new stretch starts over", () => {
    const vad = createVad(0);
    vad.feed({ rms: LOUD, prob: 0.99 }, 0);
    vad.feed({ rms: LOUD, prob: 0.99 }, 60);
    expect(vad.clear()).toBe(60);
    vad.feed({ rms: QUIET, prob: 0.01 }, 110);
    vad.feed({ rms: LOUD, prob: 0.9 }, 160);
    expect(vad.clear()).toBe(0);
    vad.feed({ rms: LOUD, prob: 0.99 }, 2_000);
    expect(vad.clear()).toBe(2 * CONV.TICK_MS);
  });

  test("case 5: without the model it is unknown, and speech begins after 250 ms as before; unknown too once the model stops", () => {
    const vad = createVad(0);
    expect([0, 50, 100, 150, 200, 250].map((t) => vad.feed(LOUD, t))).toEqual(["quiet", "quiet", "quiet", "quiet", "quiet", "speech"]);
    expect(vad.clear()).toBeNull();
    const half = createVad(0);
    for (const t of [0, 50, 100]) half.feed({ rms: LOUD, prob: 0.99 }, t);
    half.feed({ rms: LOUD, prob: null }, 150);
    half.feed({ rms: LOUD, prob: 0.99 }, 200);
    expect(half.clear()).toBeNull();
    expect(phantomThanks("Oke, terima kasih.", null)).toBe(false);
    expect(phantomThanks("Terima kasih.", null)).toBe(true); // a lone one needs no clear voice to be dropped
  });

  test("the talk-over detector counts it from where the voice began", () => {
    const cut = (prob: number | null) => {
      const d = createBargeIn();
      for (let t = 1_000; t < 5_000; t += CONV.TICK_MS) if (d.feed({ rms: LOUD, prob }, 0, null, t) === "cut") return { ms: t - 1_000, clear: d.decision()!.clear };
      throw new Error("no cut");
    };
    const his = cut(0.99);
    expect(his.clear!).toBeGreaterThanOrEqual(his.ms);
    expect(his.clear! - his.ms).toBeLessThanOrEqual(2 * CONV.TICK_MS);
    expect(cut(0.9).clear).toBe(0);
    expect(cut(null).clear).toBeNull();
  });
});

describe("in a conversation", () => {
  useConversationFakes();

  const g = globalThis as Record<string, unknown>;
  const PASS: QuickOut = { kind: "pass", mac: "" };
  const HOLD: QuickOut = { kind: "hold", mac: "" };
  const calls: QuickCall[] = [];
  let answer: QuickOut = PASS;
  let nodes: Worklet[] = [];
  let decode = Ctx.prototype.decodeAudioData;
  /** The page's framing worklet: a frame the test posts is scored as the probability it carries. */
  class Worklet {
    port = { onmessage: null as ((e: { data: Float32Array }) => void) | null, postMessage() {} };
    constructor() { nodes.push(this); }
    connect() {}
    disconnect() {}
  }

  beforeEach(async () => {
    calls.length = 0;
    nodes = [];
    answer = PASS;
    fx.settings = [{ key: "speech.cues.set", value: "soft" }]; // talking over a reply is on
    resetVad();
    g.AudioWorkletNode = Worklet;
    Object.assign(Ctx.prototype, { audioWorklet: { addModule: async () => {} }, createGain: () => ({ gain: { value: 1 }, connect() {} }) });
    Object.defineProperty(Ctx.prototype, "currentTime", { configurable: true, get: () => fx.now / 1000 });
    decode = Ctx.prototype.decodeAudioData;
    Ctx.prototype.decodeAudioData = async () => ({ duration: 60 }); // a reply longer than any sound over it
    await loadVad(async () => () => ({ prob: async (f) => Math.round(f[0]! * 100) / 100 }));
    const inner = g.fetch as typeof fetch;
    g.fetch = (async (input: unknown, init?: RequestInit) => {
      if (String(input) !== "/api/quick") return inner(input as string, init);
      const c = JSON.parse(String(init!.body)) as QuickCall;
      calls.push(c);
      return new Response(JSON.stringify(c.do === "go" || c.do === "more" ? answer : PASS), { headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;
  });
  afterEach(() => {
    delete g.AudioWorkletNode;
    Ctx.prototype.decodeAudioData = decode;
    for (const k of ["audioWorklet", "currentTime", "createGain"]) delete (Ctx.prototype as unknown as Record<string, unknown>)[k];
    resetVad();
  });

  const frame = (p: number) => nodes.at(-1)?.port.onmessage?.({ data: new Float32Array([p]) });
  /** Plays the sounds into the mic one after another, `gap` ms apart; `text` is what the recogniser writes, live and final. */
  async function sound(text: string, sounds: Series[], gap = 100): Promise<void> {
    fx.transcript = text;
    fx.level = LOUD;
    for (const series of sounds) {
      let at = 0;
      for (const [t, p] of series) { await advance(t! - at); at = t!; frame(p!); }
      await advance(32);
      frame(0.02);
      await advance(gap);
    }
    fx.level = QUIET;
  }
  /** Quiet, until the turn is over, recorded in slices so the live words come. */
  async function quiet(ms: number = CONV.END_SILENCE_MS + 500): Promise<void> {
    for (let t = 0; t < ms; t += 250) { fx.recs.at(-1)?.ondataavailable?.({ data: new Blob(["v"]) }); await advance(250); }
  }
  const steady = (p: (i: number) => number, ms: number): Series => Array.from({ length: Math.round(ms / 32) }, (_, i) => [i * 32, p(i)]);

  async function talk(o: { live?: boolean } = {}) {
    resetLiveOptions();
    fx.liveHere = "ready";
    const sent: string[] = [], states: ConvState[] = [], notes: (string | null)[] = [], live: string[] = [];
    const c = createConversation({ managerId: M, working: () => false, onNote: (n) => notes.push(n), onState: (s) => states.push(s),
      ...(o.live === false ? {} : { onLive: (t: string) => live.push(t) }), send: async (t) => { sent.push(t); return true; } });
    c.start();
    await advance(1_000);
    frame(0.02);
    return { c, sent, states, notes, live, state: () => states.at(-1) };
  }
  const asked = () => calls.filter((c) => c.do === "hint" || c.do === "go").map((c) => c.text);
  /** Not sent, no row, no quick answer asked, never on screen, no note; the mic is open. */
  const nothing = (h: Awaited<ReturnType<typeof talk>>) => {
    expect(h.sent).toEqual([]);
    expect(getHeld()).toBeNull();
    expect(asked()).toEqual([]);
    expect(h.live.filter(Boolean)).toEqual([]);
    expect(h.notes.filter(Boolean)).toEqual([]);
    expect(openMic()).not.toBeNull();
  };
  const WORDS = [["word1", "Oke, terima kasih."], ["word2", "Ya."], ["word3", "Sampai mana?"]].flatMap(([id, text]) => runsOf(id!).map(([run, s]): [string, Series, string] => [run, s, text!]));

  describe.each([["right after the button", 0], ["30 s later", 30_000]])("%s", (_when, wait) => {
    test.each(TONES)("cases 1 and 2: %s, written as a thanks, is dropped", async (_id, series) => {
      answer = HOLD;
      const h = await talk();
      await advance(wait);
      await sound("Terima kasih.", [series]);
      const began = series !== SERIES.Reflection![1]; // that run is too broken up to begin a turn at all
      expect(h.state()).toBe(began ? "hearing" : "listening");
      await quiet();
      const written = fx.fetched.filter((u) => u === "/api/speech/transcribe").length;
      if (began) expect(written).toBeGreaterThan(1); // live and final
      else expect(written).toBe(0);
      expect(h.state()).toBe("listening");
      nothing(h);
      h.c.stop(null);
    });

    test.each(WORDS)("cases 3 and 4: %s is sent once", async (_id, series, text) => {
      for (const phase of PHASES) {
        const h = await talk();
        await advance(wait + phase);
        await sound(text, [series]);
        await quiet();
        expect(h.sent).toEqual([text]);
        expect(getHeld()).toBeNull();
        h.c.stop(null);
      }
    });
  });

  test("the press outlives a tone: his next words go out unjudged", async () => {
    answer = HOLD;
    const h = await talk();
    await sound("Terima kasih.", [SERIES.Submarine![0]!]);
    await quiet();
    nothing(h);
    await sound("Buka Safari", [SERIES.word3![0]!]);
    await quiet();
    expect(h.sent).toEqual(["Buka Safari"]);
    h.c.stop(null);
  });

  /** Past a first turn, its reply playing. */
  async function speaking(says = "reply", more: Partial<VoiceEvent> = {}) {
    const h = await talk();
    await sound("Buka laporan", [SERIES.word3![0]!]);
    await quiet();
    expect(h.sent).toEqual(["Buka laporan"]);
    await advance(PRESS_MS);
    deliver({ ...clip("c0", M), text: says, ...more });
    await advance(500);
    frame(0.02);
    expect(h.state()).toBe("speaking");
    h.sent.length = h.live.length = calls.length = 0;
    h.states.splice(0, Infinity, "speaking");
    return h;
  }
  const playing = () => fx.sources.filter((s) => s.started && !s.stopped).length;

  test.each(TONES)("case 2: %s over a reply: it plays on", async (_, series) => {
    answer = HOLD;
    const h = await speaking();
    await sound("Terima kasih.", [series, series]);
    await quiet();
    expect(h.state()).toBe("speaking");
    expect(playing()).toBe(1);
    nothing(h);
    h.c.stop(null);
  });

  test("case 2: a ringtone that pauses the reply is dropped too; a thanks with an answer spoken over it goes out", async () => {
    const h = await speaking();
    // Reflection's loud stretch, ringing on: the part that sounds most like a voice.
    const loud = SERIES.Reflection![0]!.filter(([, p]) => p! >= BARGE.PROB).map(([, p], i) => [i * 32, p!]);
    await sound("Terima kasih.", [loud, loud], 0);
    expect(h.states).toContain("hearing");
    await quiet();
    expect(h.state()).toBe("speaking");
    expect(playing()).toBe(1);
    nothing(h);
    await advance(BARGE.AGAIN_MAX_MS[0]);
    await sound("Oke, terima kasih.", SERIES.word1!, 0);
    await quiet();
    expect(h.sent).toEqual([`Oke, terima kasih.\n\n${INTERRUPT_MARK}`]);
    h.c.stop(null);
  });

  describe("every sound over a reply has one outcome", () => {
    // "Stop." over a reply as measured on the real page: about 130 ms at BARGE.PROB or more.
    const SHORT: Series = [0.28, 0.91, 0.98, 0.98, 0.91, 0.5].map((p, i) => [i * 33, p]);
    const pause = () => advance(1_000);
    /** A steady clear voice for `ms`, recorded in slices so the live words come. */
    async function voice(text: string, ms: number, p = 0.97): Promise<void> {
      fx.transcript = text;
      fx.level = LOUD;
      for (let t = 0; t < ms; t += CONV.TICK_MS) {
        if (t % 250 === 0) fx.recs.at(-1)?.ondataavailable?.({ data: new Blob(["v"]) });
        frame(p);
        await advance(CONV.TICK_MS);
      }
      frame(0.02);
      fx.level = QUIET;
    }
    const playsOn = (h: Awaited<ReturnType<typeof talk>>) => {
      expect(h.states).toEqual(["speaking"]);
      expect(playing()).toBe(1);
      expect(h.sent).toEqual([]);
    };

    test("1: a 130 ms stop stops it, nothing is sent, and the next turn listens", async () => {
      const h = await speaking();
      await sound("Stop.", [SHORT]);
      await pause();
      expect(playing()).toBe(0);
      expect(h.state()).toBe("listening");
      expect(h.sent).toEqual([]);
      expect(getHeld()).toBeNull();
      expect(openMic()).not.toBeNull();
      h.c.stop(null);
    });

    test("a lone thanks that paused the reply: it plays on, and the next words carry no interrupt mark", async () => {
      const h = await speaking();
      await voice("Terima kasih.", 900);
      expect(h.states).toContain("hearing");
      await quiet();
      expect(h.state()).toBe("speaking");
      expect(playing()).toBe(1);
      nothing(h);
      fx.sources.at(-1)!.onended!();
      await advance(1_000);
      frame(0.02);
      await voice("tutup laporan", 1_500);
      await quiet();
      expect(h.sent).toEqual(["tutup laporan"]);
      h.c.stop(null);
    });

    test("2: a stop that the clip now sounding says plays on", async () => {
      const h = await speaking("then the servers stop");
      await sound("Stop.", [SHORT]);
      await pause();
      playsOn(h);
      expect(getHeld()).toBeNull();
      h.c.stop(null);
    });

    test("3: jangan stops it and waits in the row; tidak only waits in the row; a cough does nothing", async () => {
      for (const [text, stops] of [["Jangan.", true], ["Tidak.", false], ["", false]] as const) {
        setHeld(null);
        const h = await speaking();
        await sound(text, [SHORT]);
        await pause();
        if (stops) { expect(playing()).toBe(0); expect(h.state()).toBe("listening"); }
        else playsOn(h);
        expect(getHeld()?.text ?? null).toBe(text || null);
        expect(h.sent).toEqual([]);
        h.c.stop(null);
      }
    });

    test("4: a word and 200 ms later a sentence: one recording, one message, and no row for the word", async () => {
      const h = await speaking();
      let answered = () => {};
      fx.transcribeGate = new Promise((r) => { answered = r; }); // the word is still being written down
      await sound("Stop.", [SHORT], 200);
      const recs = fx.recs.length;
      expect(fx.recs.at(-1)!.state).toBe("recording");
      await voice("stop servernya sebelum rilis", 1_500);
      answered();
      fx.transcribeGate = null;
      expect(h.state()).toBe("hearing");
      expect(fx.recs).toHaveLength(recs);
      await quiet();
      expect(h.sent).toEqual([`stop servernya sebelum rilis\n\n${INTERRUPT_MARK}`]);
      expect(getHeld()).toBeNull();
      h.c.stop(null);
    });

    test("5: a tone whose writing down fails, or never ends, plays on from 0.3 s back", async () => {
      for (const never of [false, true]) {
        const h = await speaking();
        const at = fx.now - 500; // the reply began then
        if (never) fx.transcribeGate = new Promise(() => {});
        else fx.transcribeFail = { error: "down", code: "failed" };
        const n = fx.sources.length;
        fx.level = LOUD;
        for (let t = 0; h.state() !== "hearing" && t < 2_000; t += 50) { frame(0.8); await advance(50); }
        const from = (fx.now - at) / 1000 - BARGE.RESUME_BACK_S;
        frame(0.02);
        fx.level = QUIET;
        await quiet();
        if (never) {
          expect(h.state()).toBe("transcribing");
          await advance(WRITE_MIN_MS);
        }
        expect(h.state()).toBe("speaking");
        expect(fx.sources).toHaveLength(n + 1);
        expect(Math.abs(fx.sources.at(-1)!.from - from)).toBeLessThanOrEqual(0.1); // two ticks
        expect(h.notes.filter(Boolean)).toEqual([]); // no clear voice, so no note
        fx.transcribeGate = fx.transcribeFail = null;
        h.c.stop(null);
      }
    });

    test("5: with a clear voice the note says it could not be written down; twice does not end the talk", async () => {
      const h = await speaking();
      fx.transcribeFail = { error: "down", code: "failed" };
      for (let i = 0; i < 2; i++) {
        h.notes.length = 0;
        await voice("", 1_500);
        await quiet();
        expect(h.state()).toBe("speaking");
        expect(h.notes).toContain("down"); // the live words, which fail too, have their own note
        await advance(2_000);
        frame(0.02); // the model reads the reopened mic before he speaks
        await advance(CONV.TICK_MS);
      }
      h.c.stop(null);
    });

    test("6: his order whose live words come only after 5 s is not ended early", async () => {
      const h = await speaking();
      await voice("", 5_000);
      expect(h.state()).toBe("hearing");
      await voice("tunda rilis sampai besok pagi", 1_500);
      await quiet();
      expect(h.states.filter((s) => s === "transcribing")).toHaveLength(1);
      expect(h.sent).toEqual([`tunda rilis sampai besok pagi\n\n${INTERRUPT_MARK}`]);
      h.c.stop(null);
    });

    test.each(["echo", "silence", "error"])("7: Send now sends the words on screen once (%s)", async (why) => {
      const h = await speaking("the build passed and the release is ready");
      const text = why === "echo" ? "the build passed" : "tunda rilis sampai besok";
      await voice(text, 2_500, 0.8);
      expect(h.live.at(-1)).toBe(text);
      if (why !== "echo") fx.transcribeFail = { error: "none", code: why === "silence" ? "silence" : "failed" };
      h.c.sendNow();
      await advance(1_000);
      expect(h.sent).toEqual([`${text}\n\n${INTERRUPT_MARK}`]);
      h.c.stop(null);
    });

    test("8: after the Pause button nobody listens over a reply; Resume while it plays listens again", async () => {
      const h = await speaking();
      await voice("Stop.", 300);
      h.c.pause();
      await advance(0);
      expect(recording()).toEqual([]);
      await voice("tunda rilis", 3_000);
      await quiet();
      playsOn(h);
      h.c.resume();
      await advance(500);
      expect(recording()).toHaveLength(1);
      await voice("tunda rilis", 1_500);
      await quiet();
      expect(h.sent).toEqual([`tunda rilis\n\n${INTERRUPT_MARK}`]);
      h.c.stop(null);
    });

    test("9: a TV judged not his keeps the reply silent for about 20 s at a time, and needs ever more quiet to pause it again", async () => {
      answer = HOLD;
      const h = await speaking();
      const silent: number[] = [];
      let since: number | null = null;
      const NEWS = "berita malam ini dari ibu kota"; // the same line each time: the row said again sends nothing
      for (let t = 0; t < 60_000; t += 250) {
        await voice(NEWS, 250);
        frame(0.97);
        if (playing()) { if (since !== null) silent.push(fx.now - since); since = null; } else since ??= fx.now;
      }
      expect(silent).toHaveLength(2);
      expect(Math.max(...silent)).toBeLessThanOrEqual(BARGE.HOLD_MAX_MS);
      frame(0.02);
      fx.level = QUIET;
      const pausedAfter = async (ms: number) => {
        await advance(ms);
        const n = h.states.length;
        await voice(NEWS, 900);
        const was = h.states.slice(n).includes("hearing");
        await quiet();
        expect(h.state()).toBe("speaking");
        return was;
      };
      expect(await pausedAfter(2_000)).toBe(false); // quiet() after it is more than 3 s
      expect(await pausedAfter(0)).toBe(true); // the third for nothing
      expect(await pausedAfter(2_000)).toBe(false);
      expect(await pausedAfter(5_000)).toBe(true);
      expect(h.sent).toEqual([]);
      h.c.stop(null);
    });

    /** Holds the next transcription until the returned function runs. */
    const hold = () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      fx.transcribeGate = promise;
      return resolve;
    };

    test("10: a stop said while a cough is being written down is written down next", async () => {
      const h = await speaking();
      const cough = hold();
      await sound("", [SHORT], 1_000);
      await sound("Stop.", [SHORT], 1_000);
      const stop = hold();
      fx.transcript = "";
      cough();
      await advance(0);
      expect(playing()).toBe(1);
      fx.transcript = "Stop.";
      stop();
      await advance(100);
      expect(playing()).toBe(0);
      expect(h.state()).toBe("listening");
      expect(h.sent).toEqual([]);
      h.c.stop(null);
    });

    const writes = () => fx.fetched.filter((u) => u === "/api/speech/transcribe").length;

    test.each([[["", "Stop.", ""]], [["", "", "Stop."]]])("10: three brief sounds, %j, are all written down, one at a time and in order", async (texts) => {
      const h = await speaking();
      const n = writes();
      let next = hold();
      for (const text of texts) await sound(text, [SHORT], 1_000);
      for (const [i, text] of texts.entries()) {
        expect(writes()).toBe(n + i + 1);
        const known = next;
        next = hold();
        fx.transcript = text;
        known();
        await advance(100);
        const stopped = texts.slice(0, i + 1).includes("Stop.");
        expect(playing()).toBe(stopped ? 0 : 1);
        expect(h.state()).toBe(stopped ? "listening" : "speaking");
      }
      expect(writes()).toBe(n + 3);
      expect(h.sent).toEqual([]);
      expect(getHeld()).toBeNull();
      h.c.stop(null);
    });

    test("10: two words that begin his sentence while a cough is written down are part of it", async () => {
      const h = await speaking();
      const cough = hold();
      await sound("", [SHORT], 1_000);
      await sound("Stop.", [SHORT, SHORT], 200);
      await voice("stop stop servernya sebelum rilis", 1_500);
      expect(h.state()).toBe("hearing");
      fx.transcript = "";
      cough();
      await advance(0);
      expect(h.state()).toBe("hearing");
      fx.transcript = "stop stop servernya sebelum rilis";
      await quiet();
      expect(h.sent).toEqual([`stop stop servernya sebelum rilis\n\n${INTERRUPT_MARK}`]);
      expect(getHeld()).toBeNull();
      h.c.stop(null);
    });

    const ROW = "nanti kita makan siang di mana";
    /** A row that waits while the reply plays on. */
    async function rowOver() {
      answer = HOLD;
      const h = await speaking();
      await voice(ROW, 1_500);
      await quiet();
      expect(getHeld()?.text).toBe(ROW);
      expect(h.state()).toBe("speaking");
      frame(0.02); // the model reads the reopened mic before he speaks
      await pause();
      return h;
    }

    test("a brief kirim: the microphone opens once, though the row went out before it did", async () => {
      const h = await rowOver();
      const media = navigator.mediaDevices, real = media.getUserMedia;
      const granted = Promise.withResolvers<void>();
      media.getUserMedia = async (o) => { await granted.promise; return real.call(media, o); };
      devicesChange(); // so the next turn asks for a new one
      const n = fx.streams.length;
      await voice("Kirim.", 200);
      await pause();
      expect(h.sent).toEqual([ROW]);
      expect(h.state()).toBe("adding");
      granted.resolve();
      await advance(100);
      expect(fx.streams).toHaveLength(n + 1);
      expect(openMic()).not.toBeNull();
      expect(h.state()).toBe("adding");
      h.c.stop(null);
    });

    test.each(["kirim", "nothing", "the talk ends"])("a brief sound at 11.5 s of the row's 12 s, known later: %s", async (how) => {
      const h = await rowOver();
      const { at } = getHeld()!;
      await advance(at + 11_500 - fx.now);
      const known = hold();
      await sound(how === "kirim" ? "Kirim." : "", [SHORT], 250);
      if (how === "the talk ends") h.c.stop(null);
      await advance(at + HELD_MS + 300 - fx.now);
      expect(getHeld()?.text).toBe(ROW);
      if (how !== "the talk ends") known();
      await advance(100);
      expect(h.sent).toEqual(how === "kirim" ? [ROW] : []);
      expect(getHeld()?.text ?? null).toBe(how === "kirim" ? null : ROW);
      await advance(HELD_LEFT_MS);
      expect(getHeld()).toBeNull();
      h.c.stop(null);
    });

    test("a ringtone that paused the reply for nothing goes on: the reply plays on, and his sentence pauses it at once", async () => {
      const h = await speaking();
      await voice("", 6_000, 0.8);
      expect(h.states).toContain("hearing");
      expect(h.state()).toBe("speaking");
      const n = h.states.length;
      await voice("", 3_000, 0.8);
      expect(h.states).toHaveLength(n);
      expect(playing()).toBe(1);
      await voice("tunda rilis sampai besok pagi", 1_500);
      expect(h.state()).toBe("hearing");
      expect(playing()).toBe(0);
      await quiet();
      expect(h.sent).toEqual([`tunda rilis sampai besok pagi\n\n${INTERRUPT_MARK}`]);
      h.c.stop(null);
    });

    test("12: a brief manager jeda known after another voice paused the reply, with a sentence queued: silent until manager lanjut", async () => {
      const h = await speaking();
      const known = hold();
      await sound("Manager jeda.", [SHORT], 2_000);
      await voice("Manager jeda.", 1_000);
      expect(h.state()).toBe("hearing");
      deliver({ ...clip("c1", M), text: "the next sentence" });
      const n = fx.sources.length;
      known();
      await advance(3_000);
      expect(h.state()).toBe("paused");
      expect(playing()).toBe(0);
      expect(fx.sources).toHaveLength(n);
      expect(fx.streams.filter((s) => !s.tracks[0]!.stopped)).toHaveLength(1);
      await voice("manager lanjut", 1_000);
      await advance(CONV.QUICK_SILENCE_MS + 1_000);
      expect(h.state()).toBe("listening");
      expect(openMic()).not.toBeNull();
      expect(h.sent).toEqual([]);
      h.c.stop(null);
    });

    test("11: a brief word leaves the row that waits alone; kirim sends that row and ends the reply", async () => {
      answer = HOLD;
      const h = await speaking();
      await voice("nanti kita makan siang di mana", 1_500);
      await quiet();
      const row = "nanti kita makan siang di mana";
      expect(getHeld()?.text).toBe(row);
      expect(h.state()).toBe("speaking");
      fx.level = QUIET;
      await advance(1_000);
      await sound("Oke.", [SHORT]);
      await pause();
      expect(getHeld()?.text).toBe(row);
      expect(h.state()).toBe("speaking");
      await sound("Kirim.", [SHORT]);
      await pause();
      expect(h.sent).toEqual([row]);
      expect(getHeld()).toBeNull();
      expect(playing()).toBe(0);
      h.c.stop(null);
    });

    test("12: a brief manager jeda pauses, and the reply is over", async () => {
      const h = await speaking();
      await sound("Manager jeda.", [SHORT]);
      await pause();
      expect(h.state()).toBe("paused");
      expect(playing()).toBe(0);
      expect(getHeld()).toBeNull();
      expect(h.sent).toEqual([]);
      h.c.stop(null);
    });

    test("13: 25 s of his own words over a reply go out once, whole", async () => {
      const h = await speaking();
      await voice("rilisnya ditunda dulu karena servernya", 21_000);
      expect(h.state()).toBe("hearing");
      const whole = "rilisnya ditunda dulu karena servernya belum siap dan kliennya masih libur";
      await voice(whole, 4_000);
      await quiet();
      expect(h.states.filter((s) => s === "transcribing")).toHaveLength(1);
      expect(h.sent).toEqual([`${whole}\n\n${INTERRUPT_MARK}`]);
      h.c.stop(null);
    });

    test("13: an order that his words set off meanwhile runs once, and they still go out whole", async () => {
      const h = await speaking();
      answer = { kind: "steps", mac: "", did: ["open -a Safari"] };
      await voice("buka safari lalu cek", 25_000);
      expect(h.state()).toBe("hearing");
      await quiet();
      expect(calls.filter((c) => c.do === "go")).toHaveLength(1);
      expect(h.sent).toEqual([`buka safari lalu cek\n\n${INTERRUPT_MARK}`]);
      h.c.stop(null);
    });

    test("14: a stop known only after its sentence ended stops the sentences still to come, also on the host", async () => {
      let told = 0;
      resetSpeechStop(async () => { told++; });
      const h = await speaking("the build passed", { turn: "t1", seq: 0 });
      const known = hold();
      await sound("Stop.", [SHORT], 400);
      fx.sources.at(-1)!.onended!();
      await advance(1_000);
      expect(h.state()).toBe("listening");
      known();
      await advance(100);
      expect(told).toBe(1);
      const n = fx.sources.length;
      deliver({ ...clip("c1", M), text: "ready to go out", turn: "t1", seq: 1 });
      await advance(500);
      expect(fx.sources).toHaveLength(n);
      expect(h.state()).toBe("listening");
      h.c.stop(null);
    });

    test("14: known only after the whole reply ended, it stops nothing of the next one", async () => {
      const h = await speaking("the build passed", { turn: "t1", seq: 0 });
      const known = hold();
      await sound("Stop.", [SHORT], 400);
      fx.sources.at(-1)!.onended!();
      await advance(1_000);
      deliver({ ...clip("e1", M), text: "", turn: "t1", seq: 1, end: true });
      deliver({ ...clip("c1", M), text: "ready to go out", turn: "t2", seq: 0 });
      await advance(500);
      expect(h.state()).toBe("speaking");
      known();
      await advance(100);
      expect(h.state()).toBe("speaking");
      h.c.stop(null);
    });

    test("15: the microphone is lost in the middle of his sentence: the words on the screen are the turn's", async () => {
      const h = await speaking();
      await voice("tunda rilis sampai besok pagi", 2_500);
      expect(h.live.at(-1)).toBe("tunda rilis sampai besok pagi");
      fx.recs.at(-1)!.state = "inactive";
      await quiet();
      expect(h.sent).toEqual([`tunda rilis sampai besok pagi\n\n${INTERRUPT_MARK}`]);
      h.c.stop(null);
    });
  });

  test("a turn with no reply waiting for it waits for a slow transcription, and is sent", async () => {
    const h = await talk();
    let done = () => {};
    fx.transcribeGate = new Promise((r) => { done = r; });
    await sound("Buka laporan", [SERIES.word3![0]!]);
    await quiet();
    await advance(WRITE_MIN_MS + 5_000);
    expect(h.state()).toBe("transcribing");
    done();
    await advance(100);
    expect(h.sent).toEqual(["Buka laporan"]);
    h.c.stop(null);
  });

  test("case 5: without the model a lone thanks is dropped, with an answer it goes out, and less than 400 ms is dropped", async () => {
    resetVad();
    delete g.AudioWorkletNode;
    const h = await talk();
    for (const [text, ms, want] of [["Oke, terima kasih.", CONV.MIN_SPEECH_MS - 50, []], ["Terima kasih.", 600, []], ["Oke, terima kasih.", 600, ["Oke, terima kasih."]]] as const) {
      fx.transcript = text;
      fx.level = LOUD;
      await advance(ms);
      fx.level = QUIET;
      await quiet();
      expect(h.sent).toEqual([...want]);
    }
    h.c.stop(null);
  });

  test("case 6: a cough without words leaves nothing", async () => {
    const h = await talk();
    await sound("", [steady(() => 0.97, 130)]);
    expect(h.state()).toBe("hearing");
    await quiet();
    expect(h.state()).toBe("listening");
    nothing(h);
    h.c.stop(null);
  });

  test("case 7: a quiet voice right after the button is judged: sent on pass, on the row on hold", async () => {
    for (const out of [PASS, HOLD]) {
      answer = out;
      calls.length = 0;
      const h = await talk();
      await sound("Buka Safari", [steady((i) => 0.6 + (i % 4) / 10, 1_000)]);
      await quiet();
      expect(asked()).toContain("Buka Safari");
      expect(h.sent).toEqual(out === PASS ? ["Buka Safari"] : []);
      expect(getHeld()?.text ?? null).toBe(out === PASS ? null : "Buka Safari");
      h.c.stop(null);
    }
  });

  test("Send now sends the words on screen without a clear voice and without a verdict; the next turn is judged again", async () => {
    answer = HOLD;
    const h = await talk();
    await advance(PRESS_MS + 1_000); // the button that opened the microphone no longer counts
    await sound("Buka Safari", [steady(() => 0.8, 1_000)]);
    await quiet(LIVE_FALLBACK.firstMs);
    expect(h.live.at(-1)).toBe("Buka Safari");
    calls.length = 0;
    h.c.sendNow();
    await advance(500);
    expect(h.sent).toEqual(["Buka Safari"]);
    expect(asked()).toEqual([]);
    expect(getHeld()).toBeNull();
    await sound("Nanti makan apa", [steady(() => 0.8, 1_000)]);
    await quiet();
    expect(asked()).toContain("Nanti makan apa");
    expect(h.sent).toEqual(["Buka Safari"]);
    expect(getHeld()?.text).toBe("Nanti makan apa");
    h.c.stop(null);
  });

  test("Send now on a thanks written for a tone sends nothing", async () => {
    const h = await talk();
    await sound("Terima kasih.", [SERIES.Submarine![0]!]);
    await quiet(LIVE_FALLBACK.firstMs);
    expect(h.state()).toBe("hearing");
    h.c.sendNow();
    await advance(500);
    expect(h.state()).toBe("listening");
    nothing(h);
    h.c.stop(null);
  });

  test("case 8: a tone and then his order in one turn go out whole", async () => {
    const h = await talk();
    await sound("Terima kasih. Buka Safari.", [SERIES.Submarine![0]!, SERIES.word3![0]!], 600);
    await quiet();
    expect(h.sent).toEqual(["Terima kasih. Buka Safari."]);
    h.c.stop(null);
  });

  test("a thanks kept off the screen shows once enough clear voice came with it", async () => {
    const h = await talk();
    await sound("Oke, terima kasih.", [SERIES.Submarine![0]!]);
    await quiet(LIVE_FALLBACK.firstMs);
    expect(h.state()).toBe("hearing");
    expect(h.live.filter(Boolean)).toEqual([]);
    await sound("Oke, terima kasih.", [SERIES.word1![0]!]);
    expect(h.live.filter(Boolean)[0]).toBe("Oke, terima kasih.");
    await quiet();
    expect(h.sent).toEqual(["Oke, terima kasih."]);
    h.c.stop(null);
  });

  test("other live words are not lost when the final text is a thanks", async () => {
    const h = await talk();
    await sound("Buka Safari", [steady(() => 0.8, 1_000)]);
    await quiet(LIVE_FALLBACK.firstMs);
    expect(h.live.at(-1)).toBe("Buka Safari");
    fx.transcript = "Terima kasih.";
    await advance(CONV.END_SILENCE_MS);
    expect(h.sent).toEqual(["Buka Safari"]);
    h.c.stop(null);
  });

  /** A cough, a laugh or a notification: 900 ms the detector takes for a clear voice. */
  const NOISE = steady(() => 0.97, 900);

  test.each(["Terima kasih.", "Terima kasih. Terima kasih.", "Terima kasih telah menonton!", "Thank you."])(
    "a clear sound written only %p sends nothing and the page listens on", async (text) => {
      answer = HOLD;
      const h = await talk();
      await sound(text, [NOISE]);
      await quiet();
      expect(fx.fetched).toContain("/api/speech/transcribe");
      expect(h.state()).toBe("listening");
      nothing(h);
      h.c.stop(null);
    });

  test.each(["Oke, terima kasih.", "Terima kasih, buka Safari.", "Buka Safari. Terima kasih.", "Terima."])("a thanks beside other words, or an answer like it, goes out: %p", async (text) => {
    const h = await talk();
    await sound(text, [NOISE]);
    await quiet();
    expect(h.sent).toEqual([text]);
    h.c.stop(null);
  });

  test.each(["Send now", "the held key let go"])("a lone thanks ended by %s is sent once", async (how) => {
    const h = await talk();
    if (how !== "Send now") h.c.forMe(true);
    await sound("Terima kasih.", [NOISE]);
    if (how === "Send now") h.c.sendNow();
    else h.c.forMe(false, true);
    await advance(500);
    await quiet();
    expect(h.sent).toEqual(["Terima kasih."]);
    h.c.stop(null);
  });

  test("live words stay when the final text of a clear voice is a lone thanks", async () => {
    const h = await talk();
    await sound("Buka Safari", [NOISE]);
    await quiet(LIVE_FALLBACK.firstMs);
    expect(h.live.at(-1)).toBe("Buka Safari");
    fx.transcript = "Terima kasih.";
    await advance(CONV.END_SILENCE_MS);
    expect(h.sent).toEqual(["Buka Safari"]);
    h.c.stop(null);
  });

  test("case 9: under 400 ms without clear voice, live words keep it and it is judged; without them it is dropped", async () => {
    answer = HOLD;
    for (const live of [true, false]) {
      setHeld(null);
      const h = await talk({ live });
      await sound("Lanjut", [steady(() => 0.8, 330)]);
      expect(h.state()).toBe("hearing");
      await quiet();
      expect(h.sent).toEqual([]);
      expect(getHeld()?.text ?? null).toBe(live ? "Lanjut" : null);
      h.c.stop(null);
    }
  });
});
