import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { BARGE, createBargeIn, INTERRUPT_MARK } from "../src/web/lib/conversation.bargein.ts";
import { createConversation, PRESS_MS } from "../src/web/lib/conversation.loop.ts";
import { CONV, createVad, phantomThanks, type ConvState, type Hear } from "../src/web/lib/conversation.vad.ts";
import { getHeld, setHeld } from "../src/web/lib/held.client.ts";
import { LIVE_FALLBACK } from "../src/web/lib/live.fallback.ts";
import { resetLiveOptions } from "../src/web/lib/live.options.ts";
import { loadVad, resetVad } from "../src/web/lib/vad.silero.ts";
import type { QuickCall, QuickOut } from "../src/voice/quick.types.ts";
import { advance, clip, Ctx, deliver, fx, LOUD, M, openMic, QUIET, useConversationFakes } from "./conversation.harness.ts";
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
      if (id.startsWith("word1")) expect(phantomThanks("Terima kasih.", vad.clear())).toBe(false);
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
    expect(phantomThanks("Terima kasih.", null)).toBe(false);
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
    port = { onmessage: null as ((e: { data: Float32Array }) => void) | null };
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
  const WORDS = [["word1", "Terima kasih."], ["word2", "Ya."], ["word3", "Sampai mana?"]].flatMap(([id, text]) => runsOf(id!).map(([run, s]): [string, Series, string] => [run, s, text!]));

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
  async function speaking() {
    const h = await talk();
    await sound("Buka laporan", [SERIES.word3![0]!]);
    await quiet();
    expect(h.sent).toEqual(["Buka laporan"]);
    await advance(PRESS_MS);
    deliver(clip("c0", M));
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

  test("case 2: a ringtone that pauses the reply is dropped too; a thanks spoken over it goes out", async () => {
    const h = await speaking();
    // Reflection's loud stretch, ringing on: the part that sounds most like a voice.
    const loud = SERIES.Reflection![0]!.filter(([, p]) => p! >= BARGE.PROB).map(([, p], i) => [i * 32, p!]);
    await sound("Terima kasih.", [loud, loud], 0);
    expect(h.states).toContain("hearing");
    await quiet();
    expect(h.state()).toBe("speaking");
    expect(playing()).toBe(1);
    nothing(h);
    await advance(BARGE.AGAIN_MAX_MS);
    await sound("Terima kasih, terima kasih.", SERIES.word1!, 0);
    await quiet();
    expect(h.sent).toEqual([`Terima kasih, terima kasih.\n\n${INTERRUPT_MARK}`]);
    h.c.stop(null);
  });

  test("case 5: without the model a thanks goes out as before, and less than 400 ms is dropped", async () => {
    resetVad();
    delete g.AudioWorkletNode;
    const h = await talk();
    for (const [ms, want] of [[CONV.MIN_SPEECH_MS - 50, []], [600, ["Terima kasih."]]] as const) {
      fx.transcript = "Terima kasih.";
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
    await sound("Terima kasih.", [SERIES.Submarine![0]!]);
    await quiet(LIVE_FALLBACK.firstMs);
    expect(h.state()).toBe("hearing");
    expect(h.live.filter(Boolean)).toEqual([]);
    await sound("Terima kasih.", [SERIES.word1![0]!]);
    expect(h.live.filter(Boolean)[0]).toBe("Terima kasih.");
    await quiet();
    expect(h.sent).toEqual(["Terima kasih."]);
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
