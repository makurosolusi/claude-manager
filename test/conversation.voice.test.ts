import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { INTERRUPT_MARK } from "../src/web/lib/conversation.bargein.ts";
import { createConversation, PRESS_MS } from "../src/web/lib/conversation.loop.ts";
import { CONV, type ConvState, wavOf } from "../src/web/lib/conversation.vad.ts";
import * as voices from "../src/web/lib/conversation.voice.ts";
import { createVoices, lastOf, nearness, VOICE, voiceOf, type Print } from "../src/web/lib/conversation.voice.ts";
import { getHeld, sendHeld, setHeld } from "../src/web/lib/held.client.ts";
import { resetLiveOptions } from "../src/web/lib/live.options.ts";
import { withNote } from "../src/web/lib/quick.client.ts";
import { loadVad, resetVad } from "../src/web/lib/vad.silero.ts";
import { addSpeechPlayer, pauseSpeech, speechChanged } from "../src/web/lib/voice.stop.ts";
import type { QuickCall, QuickOut } from "../src/voice/quick.types.ts";
import { advance, clip, Ctx, deliver, devicesChange, fx, LOUD, M, QUIET, useConversationFakes } from "./conversation.harness.ts";

// T-2469: another person's voice is not sent as his. Every print here is made up; none comes from a person.

/** Voices as directions: his, a TV's, the manager's own; `near(x)` is x near to his. */
const HIS = [1, 0, 0], TV = [0, 1, 0], AGENT = [0, 0, 1];
const near = (x: number) => [x, Math.sqrt(1 - x * x), 0];

describe("nearness and voiceOf", () => {
  test("the cosine, whatever the lengths of the prints; nothing for prints that can't be compared", () => {
    expect(nearness([2, 0], [5, 0])).toBe(1);
    expect(nearness([1, 0], [0, 3])).toBe(0);
    expect(nearness([1, 1], [1, 0])).toBeCloseTo(Math.SQRT1_2);
    expect(nearness([0, 0], [1, 0])).toBeNaN();
    expect(nearness([1], [1, 0])).toBeNaN();
  });

  test.each([
    [0, 0.99, "unsure"], [NaN, 3, "unsure"],
    [0.215, 1, "other"], [0.216, 1, "maybe"], [0.282, 1.4, "maybe"], [0.283, 1, "his"],
    [0.249, 1.5, "other"], [0.25, 1.5, "maybe"], [0.338, 1.9, "maybe"], [0.339, 1.5, "his"],
    [0.249, 2, "other"], [0.349, 2, "maybe"], [0.35, 9, "his"],
  ] as const)("%p near at %p s is %s", (n, s, who) => expect(voiceOf(n, s)).toBe(who));
});

describe("in a conversation", () => {
  useConversationFakes();

  const g = globalThis as Record<string, unknown>;
  const PASS: QuickOut = { kind: "pass", mac: "" };
  const HOLD: QuickOut = { kind: "hold", mac: "" };
  const calls: QuickCall[] = [];
  let answer: QuickOut | "hang" = PASS;
  let nodes: Worklet[] = [];
  let decode = Ctx.prototype.decodeAudioData;
  /** What the voice check says of the microphone's sound, and of the reply's own (the only WAV: nothing can be trimmed here). */
  let speaks: () => unknown = () => ({ print: null });
  let reply: unknown = { print: null };
  let looked = 0;
  class Worklet {
    port = { onmessage: null as ((e: { data: Float32Array }) => void) | null, postMessage() {} };
    constructor() { nodes.push(this); }
    connect() {}
    disconnect() {}
  }

  beforeEach(async () => {
    calls.length = looked = 0;
    nodes = [];
    answer = PASS;
    speaks = () => ({ print: null });
    reply = { print: null };
    fx.voice = (type) => { if (type === "audio/wav") return reply; looked++; return speaks(); };
    fx.settings = [{ key: "speech.cues.set", value: "soft" }]; // talking over a reply is on
    resetVad();
    g.AudioWorkletNode = Worklet;
    Object.assign(Ctx.prototype, { audioWorklet: { addModule: async () => {} }, createGain: () => ({ gain: { value: 1 }, connect() {} }) });
    Object.defineProperty(Ctx.prototype, "currentTime", { configurable: true, get: () => fx.now / 1000 });
    decode = Ctx.prototype.decodeAudioData;
    Ctx.prototype.decodeAudioData = async () => ({ duration: 120, sampleRate: 100, getChannelData: () => new Float32Array(12_000) }) as { duration: number };
    await loadVad(async () => () => ({ prob: async (f) => Math.round(f[0]! * 100) / 100 }));
    const inner = g.fetch as typeof fetch;
    g.fetch = (async (input: unknown, init?: RequestInit) => {
      if (String(input) !== "/api/quick") return inner(input as string, init);
      const c = JSON.parse(String(init!.body)) as QuickCall;
      calls.push(c);
      const judges = c.do === "go" || c.do === "more";
      if (judges && answer === "hang") return new Promise<Response>(() => {});
      return new Response(JSON.stringify(judges ? answer : PASS), { headers: { "Content-Type": "application/json" } });
    }) as typeof fetch;
  });
  afterEach(() => {
    delete g.AudioWorkletNode;
    Ctx.prototype.decodeAudioData = decode;
    for (const k of ["audioWorklet", "currentTime", "createGain"]) delete (Ctx.prototype as unknown as Record<string, unknown>)[k];
    resetVad();
  });

  const is = (print: number[], seconds = 2) => { speaks = () => ({ print, seconds } satisfies Print); };
  const frame = (p: number) => nodes.at(-1)?.port.onmessage?.({ data: new Float32Array([p]) });
  const slice = () => fx.recs.at(-1)?.ondataavailable?.({ data: new Blob(["v"]) });
  /** A clear voice for `ms`, recorded in slices so the live words come; `each` runs before every tick and
   *  ends the voice with false. */
  async function voice(text: string, ms: number, each?: () => boolean | void): Promise<void> {
    fx.transcript = text;
    fx.level = LOUD;
    for (let t = 0; t < ms; t += CONV.TICK_MS) {
      if (each?.() === false) break;
      if (t % 250 === 0) slice();
      frame(0.97);
      await advance(CONV.TICK_MS);
    }
    frame(0.02);
    fx.level = QUIET;
  }
  async function quiet(ms: number = CONV.END_SILENCE_MS + 500): Promise<void> {
    for (let t = 0; t < ms; t += 250) { slice(); await advance(250); }
  }
  const say = async (text: string, ms = 2_000) => { await voice(text, ms); await quiet(); };
  const judged = () => calls.filter((c) => c.do === "hint" || c.do === "go") as (QuickCall & { otherMs?: number })[];
  const row = () => getHeld()?.text ?? null;

  /** `first`: the voice of his first turn, right after the button, which is sent and makes the sample; then the press is over. */
  async function talk(first: number[] | null = HIS, name: string | null = null, live = true) {
    resetLiveOptions();
    fx.liveHere = "ready";
    const sent: string[] = [], states: ConvState[] = [], notes: (string | null)[] = [];
    const c = createConversation({ managerId: M, working: () => false, name: () => name, onNote: (n) => notes.push(n), onState: (s) => states.push(s), ...(live ? { onLive: () => {} } : {}),
      send: async (t) => { sent.push(t); return true; } });
    c.start();
    await advance(1_000);
    frame(0.02);
    if (first) {
      is(first);
      await say("Buka laporan");
      expect(sent).toEqual(["Buka laporan"]);
      await advance(PRESS_MS);
      sent.length = calls.length = looked = 0;
    }
    return { c, sent, states, notes, state: () => states.at(-1) };
  }
  /** The same with a reply playing. */
  async function speaking(first: number[] | null = HIS, name: string | null = null) {
    const h = await talk(first, name);
    deliver({ ...clip("c0", M), text: "the report is open now" });
    await advance(500);
    frame(0.02);
    expect(h.state()).toBe("speaking");
    h.states.splice(0, Infinity, "speaking");
    return h;
  }
  const playing = () => fx.sources.filter((s) => s.started && !s.stopped).length;

  test("case 1: his next turn is judged by its words, and nothing is told about another voice", async () => {
    const h = await talk();
    await say("tutup laporan itu");
    expect(h.sent).toEqual(["tutup laporan itu"]);
    answer = HOLD;
    await say("kamu sudah makan belum");
    expect(h.sent).toHaveLength(1);
    expect(row()).toBe("kamu sudah makan belum");
    expect(judged().length).toBeGreaterThan(0);
    expect(judged().some((c) => "otherMs" in c)).toBe(false);
    h.c.stop(null);
  });

  test("a dropped lone thanks never becomes his voice sample: his first sentence is sent, not held", async () => {
    const h = await talk(null);
    is(TV, 5);
    await say("Terima kasih.", 900);
    expect(h.sent).toEqual([]);
    expect(row()).toBeNull();
    await advance(PRESS_MS); // the button no longer makes the next words his
    is(HIS, 5);
    await say("buka kalender");
    expect(h.sent).toEqual(["buka kalender"]);
    expect(row()).toBeNull();
    h.c.stop(null);
  });

  test("case 2: another voice's order waits in the row, and the judge is not asked at its end", async () => {
    const h = await talk(HIS, null, false); // without live words the only question is the one at the end
    is(TV);
    const written = Promise.withResolvers<void>();
    fx.transcribeGate = written.promise; // writing it down takes longer than its print
    await say("hapus semua laporan");
    written.resolve();
    await advance(500);
    expect(h.sent).toEqual([]);
    expect(row()).toBe("hapus semua laporan");
    expect(judged()).toEqual([]);
    is(HIS);
    await say("buka kalender");
    expect(new Set(judged().map((c) => c.text))).toEqual(new Set(["buka kalender"]));
    h.c.stop(null);
  });

  test("only the first 10 s of a long turn are compared, as a whole WAV", async () => {
    const inner = g.fetch as typeof fetch, bodies: Blob[] = [];
    g.fetch = (async (input: unknown, init?: RequestInit) => { if (String(input) === "/api/speech/voice") bodies.push(init!.body as Blob); return inner(input as string, init); }) as typeof fetch;
    const blob = wavOf(new Float32Array(1_200).fill(0.5), 100); // 12 s
    createVoices().begin(false).over({ blob, ms: 12_000, heard: 12_000, clear: 12_000, speech: [] }, false);
    await advance(0);
    const sound = new DataView(await bodies[0]!.arrayBuffer());
    expect(bodies).toHaveLength(1);
    expect(sound.byteLength).toBe(44 + 2_000);
    expect([sound.getUint32(4, true), sound.getUint32(40, true)]).toEqual([36 + 2_000, 2_000]);
    expect(sound.getInt16(44 + 1_998, true)).toBeGreaterThan(16_000);
  });

  test("case 3: a voice that may be his is judged by its words; the next question carries how long ago it was", async () => {
    const h = await talk();
    is(near(0.3));
    answer = HOLD;
    await say("tutup laporan itu");
    expect(row()).toBe("tutup laporan itu");
    calls.length = 0;
    is(HIS);
    answer = PASS;
    await advance(5_000);
    await say("buka kalender");
    expect(h.sent).toEqual(["buka kalender"]);
    const ms = judged().map((c) => c.otherMs!);
    expect(ms.length).toBeGreaterThan(0);
    expect(Math.min(...ms)).toBeGreaterThan(5_000);
    expect(Math.max(...ms)).toBeLessThan(15_000);
    // Sent after all, a "maybe" is no other voice: the time still runs from the first one.
    calls.length = 0;
    is(near(0.3));
    await say("tutup kalender");
    is(HIS);
    await say("buka surat");
    expect(h.sent).toHaveLength(3);
    expect(Math.min(...judged().map((c) => c.otherMs!))).toBeGreaterThan(9_000);
    h.c.stop(null);
  });

  test.each([[8_000, false], [70_000, true]])("case 4: %p ms after another voice a turn the judge can't judge in time: sent %p", async (wait, sent) => {
    const h = await talk();
    is(TV);
    await say("hapus semua laporan");
    is(HIS);
    answer = "hang";
    await advance(wait);
    await say("buka kalender");
    await advance(5_000); // the judge's time runs out
    expect(h.sent).toEqual(sent ? ["buka kalender"] : []);
    expect(row()).toBe(sent ? null : "buka kalender");
    h.c.stop(null);
  });

  test("case 5: a TV over a reply: two looks, then the reply plays on and the row shows the words", async () => {
    const h = await speaking();
    is(TV);
    await voice("berita malam ini dari ibu kota", 6_000, () => looked < 2);
    expect(looked).toBe(2);
    expect(h.states).toContain("hearing");
    expect(h.state()).toBe("speaking");
    expect(playing()).toBe(1);
    expect(h.sent).toEqual([]);
    expect(row()).toBe("berita malam ini dari ibu kota");
    h.c.stop(null);
  });

  test("case 5: the looks come at 1.5 s and 2.5 s of speech, and the reply is back within 0.5 s of the second", async () => {
    const h = await speaking();
    is(TV);
    const began = fx.now, at: number[] = [];
    const print = speaks;
    speaks = () => { at.push(fx.now); return print(); };
    let back = 0;
    await voice("berita malam ini dari ibu kota", 3_500, () => { if (at.length === 2 && !back && playing()) back = fx.now; });
    expect(at).toHaveLength(2);
    expect(Math.abs(at[0]! - began - 1_500)).toBeLessThanOrEqual(200);
    expect(Math.abs(at[1]! - at[0]! - 1_000)).toBeLessThanOrEqual(100);
    expect(back - at[1]!).toBeGreaterThanOrEqual(0);
    expect(back - at[1]!).toBeLessThanOrEqual(500);
    h.c.stop(null);
  });

  test("case 6: one bad look at his long sentence changes nothing: it is sent whole, once, from one recording", async () => {
    const h = await speaking();
    speaks = () => ({ print: looked === 1 ? TV : HIS, seconds: 2 });
    let recs = 0;
    const seen = new Set<unknown>();
    await voice("tunda rilis sampai besok pagi karena ujiannya belum selesai", 6_000, () => { if (h.state() === "hearing") { seen.add(fx.recs.at(-1)); recs = fx.recs.length; } });
    expect(looked).toBeGreaterThanOrEqual(4);
    expect(h.state()).toBe("hearing");
    expect(seen.size).toBe(1);
    expect(fx.recs).toHaveLength(recs);
    await quiet();
    expect(h.states.filter((s) => s === "transcribing")).toHaveLength(1);
    expect(h.sent).toEqual([`tunda rilis sampai besok pagi karena ujiannya belum selesai\n\n${INTERRUPT_MARK}`]);
    expect(row()).toBeNull();
    h.c.stop(null);
  });

  test("case 7: a TV that got into the sample first can't lock him out: he sends his held turn, and is known from then on", async () => {
    const h = await talk(TV);
    is(HIS);
    await say("buka kalender");
    expect(h.sent).toEqual([]);
    expect(row()).toBe("buka kalender");
    sendHeld(M);
    await advance(100);
    expect(h.sent).toEqual(["buka kalender"]);
    calls.length = 0;
    await say("tutup kalender");
    expect(h.sent).toEqual(["buka kalender", "tutup kalender"]);
    expect(judged().some((c) => "otherMs" in c)).toBe(false);
    is(TV);
    await say("berita malam ini");
    expect(h.sent).toHaveLength(2);
    h.c.stop(null);
  });

  test.each([["no print", () => ({ print: null })], ["500", () => 500], ["never", () => new Promise(() => {})], ["nonsense", () => ({ print: "x" })]])("case 8: the check answers %s: everything as without it", async (what, says) => {
    const warned = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const h = await talk(null);
      speaks = says;
      await say("buka laporan");
      await advance(PRESS_MS);
      await say("tutup laporan");
      expect(h.sent).toEqual(["buka laporan", "tutup laporan"]);
      expect(h.notes.filter(Boolean)).toEqual([]);
      expect(row()).toBeNull();
      expect(judged().some((c) => "otherMs" in c)).toBe(false);
      expect(warned.mock.calls.filter((c) => String(c[0]).includes("voice could not be compared")).length).toBe(what === "500" ? 1 : 0);
      h.c.stop(null);
    } finally { warned.mockRestore(); }
  });

  test("case 9: a print that comes after the turn went out changes nothing of it, and still makes the sample", async () => {
    const h = await talk(null);
    const late = Promise.withResolvers<Print>();
    speaks = () => late.promise;
    await say("buka laporan");
    expect(h.sent).toEqual(["buka laporan"]);
    late.resolve({ print: HIS, seconds: 2 });
    await advance(PRESS_MS);
    expect(h.sent).toHaveLength(1);
    is(TV);
    await say("hapus semua laporan");
    expect(h.sent).toHaveLength(1);
    expect(row()).toBe("hapus semua laporan");
    h.c.stop(null);
  });

  test("case 10: a new conversation knows nobody, and a late answer of the old one teaches it nothing", async () => {
    const h = await talk(null);
    const late = Promise.withResolvers<Print>();
    speaks = () => late.promise;
    await say("buka laporan");
    h.c.stop(null);
    h.c.start();
    await advance(1_000);
    frame(0.02);
    late.resolve({ print: HIS, seconds: 5 });
    await advance(PRESS_MS + 500);
    is(TV);
    await say("tutup laporan");
    expect(h.sent).toEqual(["buka laporan", "tutup laporan"]);
    h.c.stop(null);
  });

  test("case 11: another microphone starts a new sample", async () => {
    const h = await talk();
    fx.device = "mic-2";
    devicesChange();
    is(HIS);
    await say("tutup laporan"); // spoken into the old one; the next opens after it
    is(TV); // the same person sounds like this in the new one
    await say("buka kalender");
    expect(h.sent).toEqual(["tutup laporan", "buka kalender"]);
    is(HIS);
    await say("hapus kalender");
    expect(h.sent).toHaveLength(2);
    expect(row()).toBe("hapus kalender");
    h.c.stop(null);
  });

  test("case 12: a turn too short to tell goes as today", async () => {
    const h = await talk();
    is(TV, 0.7);
    await say("Ya.", 700);
    expect(h.sent).toEqual(["Ya."]);
    h.c.stop(null);
  });

  test("case 13: the manager's own voice coming back sends nothing, leaves no row, and the reply plays on", async () => {
    reply = { print: AGENT, seconds: 5 };
    const h = await speaking();
    is([0.1, 0, 0.99]);
    await voice("sesuatu yang lain sama sekali", 3_000, () => looked < 2);
    await quiet(1_000);
    expect(h.states).toContain("hearing");
    expect(h.state()).toBe("speaking");
    expect(playing()).toBe(1);
    expect(h.sent).toEqual([]);
    expect(row()).toBeNull();
    h.c.stop(null);
  });

  test("case 14: a turn he sends himself goes out whatever it sounds like, and marks no other voice", async () => {
    const h = await talk();
    is(TV);
    await voice("hapus semua laporan", 2_000);
    h.c.sendNow();
    await advance(500);
    expect(h.sent).toEqual(["hapus semua laporan"]);
    calls.length = 0;
    is(HIS);
    await say("buka kalender");
    expect(judged().some((c) => "otherMs" in c)).toBe(false);
    h.c.stop(null);
  });

  test("a reply that waits: his call name in the live words means no look ends the turn", async () => {
    const h = await speaking(HIS, "Dian");
    is(TV);
    await voice("Dian tolong tunda rilis sampai besok", 5_000);
    expect(h.state()).toBe("hearing");
    h.c.stop(null);
  });

  test("case 15: a TV through a whole reply keeps it silent for less than 12 s of 46 s", async () => {
    answer = HOLD;
    const h = await speaking();
    is(TV);
    const looks: number[] = [], silent: number[] = [];
    const print = speaks;
    speaks = () => { looks.push(fx.now); return print(); };
    let since: number | null = null;
    await voice("berita malam ini dari ibu kota", 46_000, () => {
      if (playing()) { if (since !== null) silent.push(fx.now - since); since = null; } else since ??= fx.now;
    });
    if (since !== null) silent.push(fx.now - since);
    const total = silent.reduce((a, b) => a + b, 0);
    expect(silent.length).toBeGreaterThan(0);
    expect(looks.length).toBeGreaterThanOrEqual(2 * silent.length - 1);
    expect(Math.max(...silent)).toBeLessThanOrEqual(3_500);
    expect(total).toBeLessThan(12_000);
    expect(h.sent).toEqual([]);
    h.c.stop(null);
  });

  /** Every sound can be cut to its speech; what a request said of the length of its sound, by path. */
  function cuttable(): { path: string; seconds: number }[] {
    const inner = g.fetch as typeof fetch, out: { path: string; seconds: number }[] = [];
    g.OfflineAudioContext = class { decodeAudioData = async () => ({ getChannelData: () => new Float32Array(16_000 * 60) }); };
    fx.voice = () => { looked++; return speaks(); };
    g.fetch = (async (input: unknown, init?: RequestInit) => {
      const s = new Headers(init?.headers).get("x-audio-seconds");
      if (s) out.push({ path: String(input), seconds: Number(s) });
      return inner(input as string, init);
    }) as typeof fetch;
    return out;
  }

  test("the last speech of a turn, without its pauses", () => {
    const speech = [{ from: 0, to: 2_000 }, { from: 5_000, to: 7_000 }, { from: 9_000, to: 10_500 }];
    expect(lastOf(speech, 3_000)).toEqual([{ from: 5_500, to: 7_000 }, { from: 9_000, to: 10_500 }]);
    expect(lastOf(speech, 1_000)).toEqual([{ from: 9_500, to: 10_500 }]);
    expect(lastOf(speech, 60_000)).toEqual(speech);
    expect(lastOf([], 3_000)).toEqual([]);
  });

  test.each([[6_000, null], [12_000, HIS]])("a look prints the last 3 s only, and the looks go on: after %p ms of another print the turn ends", async (ms, first) => {
    try {
      const h = await speaking();
      const asked = cuttable(), began = fx.now;
      speaks = () => ({ print: fx.now - began < ms ? first : TV, seconds: 3 });
      let ended = 0;
      await voice("berita malam ini dari ibu kota", 16_000, () => { if (h.states.includes("hearing") && h.state() !== "hearing") { ended = fx.now - began; return false; } });
      expect(ended).toBeGreaterThan(ms);
      expect(ended).toBeLessThanOrEqual(ms + 2_300);
      const lengths = asked.filter((a) => a.path === "/api/speech/voice").map((a) => a.seconds);
      expect(lengths.length).toBeGreaterThan(5);
      expect(Math.max(...lengths)).toBeLessThanOrEqual(3.5); // with the 250 ms kept on both sides
      h.c.stop(null);
    } finally { delete g.OfflineAudioContext; }
  });

  /** A TV paused the reply, two looks ended its turn, and it still sounds while the reply plays on: from now on it only ducks. */
  async function barred(h: Awaited<ReturnType<typeof speaking>>, text = "berita malam ini", print = TV) {
    is(print);
    await voice(text, 6_000, () => !(h.states.includes("hearing") && h.state() === "speaking" && playing()));
    expect(row()).toBe(text);
    looked = 0;
    h.states.splice(0, Infinity, "speaking");
  }
  const opens = (h: { states: ConvState[] }) => h.states.includes("hearing");

  test("the bar opens for his voice at the first look, and his turn has every word since he began", async () => {
    try {
      const h = await speaking();
      await barred(h);
      const asked = cuttable(), began = fx.now;
      is(HIS);
      let at = 0;
      await voice("tunda rilis sampai besok pagi", 4_000, () => { if (!at && opens(h)) at = fx.now - began; });
      expect(at).toBeGreaterThanOrEqual(1_500);
      expect(at).toBeLessThanOrEqual(1_750);
      expect(playing()).toBe(0);
      await quiet();
      expect(h.sent).toHaveLength(1);
      expect(h.sent[0]).toBe(`tunda rilis sampai besok pagi\n\n${INTERRUPT_MARK}`);
      // The last one is the turn; those before are the live words.
      expect(asked.findLast((a) => a.path === "/api/speech/transcribe")!.seconds).toBeGreaterThanOrEqual(4);
      h.c.stop(null);
    } finally { delete g.OfflineAudioContext; }
  });

  test("he said it all before his print came: the recording is kept, and nothing of it is lost", async () => {
    const h = await speaking();
    await barred(h);
    const late = Promise.withResolvers<Print>();
    speaks = () => late.promise;
    let recs = 0;
    await voice("tunda rilis sampai besok", 2_000, () => { recs = fx.recs.length; });
    await quiet(4_000); // longer than a quiet recording is kept
    expect(looked).toBe(1);
    expect(opens(h)).toBe(false);
    expect(fx.recs).toHaveLength(recs);
    speaks = () => ({ print: HIS, seconds: 2 });
    late.resolve({ print: HIS, seconds: 2 });
    await quiet();
    expect(h.sent).toEqual([`tunda rilis sampai besok\n\n${INTERRUPT_MARK}`]);
    h.c.stop(null);
  });

  test("a word already being written down on its own is not written down twice", async () => {
    const h = await speaking();
    await barred(h);
    is(HIS);
    fx.transcript = "jangan";
    const said = Promise.withResolvers<void>();
    fx.transcribeGate = said.promise;
    fx.level = LOUD;
    for (let t = 0; t < 200; t += CONV.TICK_MS) { frame(0.97); await advance(CONV.TICK_MS); }
    frame(0.02);
    await advance(300);
    await voice("jangan hapus laporan itu", 3_000);
    expect(opens(h)).toBe(true);
    said.resolve();
    await quiet();
    expect(h.sent).toEqual([`jangan hapus laporan itu\n\n${INTERRUPT_MARK}`]);
    expect(row()).toBe("berita malam ini"); // the TV's, from before
    h.c.stop(null);
  });

  // The live words open only once the reply pauses.
  test("words without their beginning are never asked about: only the whole turn is, once", async () => {
    const h = await speaking();
    await barred(h);
    calls.length = 0;
    is(HIS);
    await voice("hapus semua laporan", 3_000);
    await quiet(750); // the live words of the pause
    expect(h.state()).toBe("hearing");
    fx.transcript = "jangan hapus semua laporan";
    await quiet();
    expect(judged().every((c) => c.text!.endsWith("jangan hapus semua laporan"))).toBe(true);
    expect(judged().filter((c) => c.do === "go")).toHaveLength(1);
    h.c.stop(null);
  });

  test.each<[string, () => unknown]>([
    ["a voice a little too far from his", () => ({ print: near(0.44), seconds: 3 })], ["no print", () => ({ print: null })], ["500", () => 500],
    ["another voice", () => ({ print: TV, seconds: 3 })], ["too little speech", () => ({ print: HIS, seconds: 0.9 })],
  ])("the bar stays shut for %s", async (_, says) => {
    const warned = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const h = await speaking();
      await barred(h);
      speaks = says;
      await voice("berita malam ini", 5_000);
      expect(looked).toBeGreaterThanOrEqual(4);
      expect(opens(h)).toBe(false);
      expect(playing()).toBe(1);
      h.c.stop(null);
    } finally { warned.mockRestore(); }
  });

  test("the bar stays shut for the reply's own echo, though the two voices are alike", async () => {
    reply = { print: [0.5, 0, 0.87], seconds: 5 };
    const h = await speaking();
    await barred(h);
    is([0.5, 0, 0.87]);
    await voice("berita malam ini", 4_000);
    expect(looked).toBeGreaterThanOrEqual(3);
    expect(opens(h)).toBe(false);
    h.c.stop(null);
  });

  test("no request while nothing is barred, without a sample, or on another microphone", async () => {
    const h = await speaking();
    is(HIS);
    fx.level = LOUD;
    for (let t = 0; t < 4_000; t += CONV.TICK_MS) { frame(0.55); await advance(CONV.TICK_MS); } // speech, but not enough to duck the reply
    expect(looked).toBe(0);
    fx.device = "mic-2"; // the microphone that opens when the reply plays on
    devicesChange();
    await barred(h);
    is(HIS);
    await voice("tunda rilis", 4_000);
    expect(looked).toBe(0);
    expect(opens(h)).toBe(false);
    h.c.stop(null);
  });

  test.each(["ended", "stopped"])("an answer that comes after the reply %s opens nothing", async (how) => {
    const h = await speaking();
    await barred(h);
    const late = Promise.withResolvers<Print>();
    speaks = () => late.promise;
    await voice("tunda rilis", 2_000);
    expect(looked).toBe(1);
    if (how === "stopped") h.c.interrupt();
    else fx.sources.findLast((s) => s.started && !s.stopped)!.onended!();
    await advance(1_000);
    const state = h.state();
    expect(state).not.toBe("speaking");
    late.resolve({ print: HIS, seconds: 2 });
    await advance(500);
    expect(h.state()).toBe(state);
    expect(opens(h)).toBe(false);
    h.c.stop(null);
  });

  test("his voice, held by the judge, opens the bar no second time during that reply", async () => {
    const h = await speaking();
    await barred(h);
    answer = HOLD;
    is(HIS);
    await voice("dan sekarang cuaca", 8_000, () => { if (opens(h)) is(TV); return !(opens(h) && h.state() === "speaking" && playing()); });
    expect(opens(h)).toBe(true);
    expect(h.sent).toEqual([]);
    h.states.splice(0, Infinity, "speaking");
    looked = 0;
    is(HIS);
    await voice("besok hujan", 6_000);
    expect(opens(h)).toBe(false);
    expect(looked).toBe(0);
    h.c.stop(null);
  });

  /** A TV for `before` ms, his `text` for `ms`, and the TV again, all without a gap, until his words are out (at most 12 s more). Gives
   *  back how long after his last word his turn was over. */
  async function amid(h: { sent: string[]; states: ConvState[] }, before: number, text: string, ms: number): Promise<number> {
    const began = fx.now, end = began + before + ms, n = h.sent.length;
    speaks = () => ({ print: fx.now - began <= before || fx.now > end ? TV : HIS, seconds: 3 });
    let over = Infinity;
    await voice(text, before + ms + 12_000, () => {
      if (fx.now > end && over === Infinity && h.states.at(-1) !== "hearing") over = fx.now - end;
      return h.sent.length === n;
    });
    return over;
  }
  const written = (asked: { path: string; seconds: number }[]) => asked.findLast((a) => a.path === "/api/speech/transcribe")!.seconds;

  test("his sentence over a TV and a reply is sent, just his words, soon after his last one", async () => {
    const h = await speaking();
    await barred(h);
    expect(playing()).toBe(1);
    expect(await amid(h, 0, "tolong cek laporan yang kemarin sore", 3_200)).toBeLessThanOrEqual(4_300);
    expect(h.sent).toEqual([`tolong cek laporan yang kemarin sore\n\n${INTERRUPT_MARK}`]);
    expect(playing()).toBe(0);
    expect(row()).toBe("berita malam ini");
    h.c.stop(null);
  });

  test("the TV before and after him is cut from what is written down", async () => {
    try {
      const h = await speaking();
      await barred(h);
      const asked = cuttable();
      await amid(h, 8_000, "tolong cek laporan", 3_000);
      expect(h.sent).toEqual([`tolong cek laporan\n\n${INTERRUPT_MARK}`]);
      expect(written(asked)).toBeGreaterThanOrEqual(3);
      expect(written(asked)).toBeLessThanOrEqual(7.6); // 5 s before the look that heard him, and at most 2 s after it, with the 250 ms on both sides
      h.c.stop(null);
    } finally { delete g.OfflineAudioContext; }
  });

  test("the name in his words does not keep his turn open while a TV goes on after him", async () => {
    const h = await speaking(HIS, "Amel");
    await barred(h);
    expect(await amid(h, 0, "Amel, tolong cek laporan", 3_000)).toBeLessThanOrEqual(4_300);
    expect(h.sent).toEqual([`Amel, tolong cek laporan\n\n${INTERRUPT_MARK}`]);
    h.c.stop(null);
  });

  test("he talks on for 40 s over a paused reply: his turn is not ended, and goes out whole", async () => {
    try {
      const h = await speaking();
      await barred(h);
      const asked = cuttable();
      is(HIS, 3);
      await voice("cerita yang panjang sekali", 40_000);
      expect(h.states).toEqual(["speaking", "hearing"]);
      await quiet();
      expect(h.sent).toEqual([`cerita yang panjang sekali\n\n${INTERRUPT_MARK}`]);
      expect(written(asked)).toBeGreaterThanOrEqual(40);
      h.c.stop(null);
    } finally { delete g.OfflineAudioContext; }
  });

  test("every second look misses him: his turn goes on", async () => {
    const h = await speaking();
    await barred(h);
    speaks = () => ({ print: looked % 2 ? HIS : TV, seconds: 3 });
    await voice("tunda rilis sampai besok pagi", 9_000);
    expect(looked).toBeGreaterThanOrEqual(7);
    expect(h.states).toEqual(["speaking", "hearing"]);
    h.c.stop(null);
  });

  /** When the looks came from now on, and whether each heard him. */
  function lookTimes(): { at: number; his: boolean }[] {
    const print = speaks, out: { at: number; his: boolean }[] = [];
    speaks = () => { const p = print() as Print; out.push({ at: fx.now, his: p.print === HIS }); return p; };
    return out;
  }

  test("a quiet room: he is looked at while he speaks, and his sentence goes out whole, once, when it did before", async () => {
    try {
      const h = await talk(), asked = cuttable();
      is(HIS, 3);
      await voice("buka laporan yang kemarin", 6_000);
      expect(looked).toBeGreaterThanOrEqual(4);
      expect(h.sent).toEqual([]);
      const last = fx.now;
      let out = 0;
      while (!out && fx.now - last < 5_000) { await quiet(250); if (h.sent.length) out = fx.now - last; }
      expect(out).toBe(CONV.END_SILENCE_MS + 250); // his pause, seen in steps of 250 ms
      expect(h.sent).toEqual(["buka laporan yang kemarin"]);
      expect(h.states.filter((s) => s === "transcribing")).toHaveLength(2); // his first turn and this one
      expect(written(asked)).toBeGreaterThanOrEqual(6);
      h.c.stop(null);
    } finally { delete g.OfflineAudioContext; }
  });

  test("no reply, and a TV nobody heard before begins in his turn: just his words go out, soon after his last one", async () => {
    try {
      const h = await talk(), asked = cuttable();
      const began = fx.now, end = began + 8_500;
      speaks = () => ({ print: fx.now - began <= 5_000 || fx.now > end ? TV : HIS, seconds: 3 });
      const looks = lookTimes();
      let over = Infinity;
      await voice("buka kalender", 28_500, () => { if (over === Infinity && fx.now > end && h.state() !== "hearing") over = fx.now - end; return !h.sent.length; });
      expect(over).toBeLessThanOrEqual(2_300);
      expect(h.sent).toEqual(["buka kalender"]);
      const first = looks.findIndex((l) => l.his), missed = looks.findIndex((l, i) => i > first && !l.his);
      expect(first).toBeGreaterThan(0);
      expect(looks).toHaveLength(missed + 2);
      // 5 s before the look that heard him, up to 1.5 s before the first that missed him, with the 250 ms on both sides.
      expect(Math.abs(written(asked) - (looks[missed]!.at - 1_500 - (looks[first]!.at - 5_000) + 500) / 1_000)).toBeLessThanOrEqual(0.2);
      h.c.stop(null);
    } finally { delete g.OfflineAudioContext; }
  });

  test("a soft TV after him, of which 300 ms in each second are found, ends his turn about as fast", async () => {
    try {
      const h = await talk(), asked = cuttable();
      is(HIS, 3);
      await voice("buka kalender", 3_500);
      const end = fx.now;
      speaks = () => ({ print: fx.now - end < VOICE.LOOK_MS / 2 ? HIS : TV, seconds: 3 }); // half of a look must be the TV
      for (let t = 0; t < 20_000 && h.state() === "hearing"; t += CONV.TICK_MS) {
        if (t % 250 === 0) slice();
        frame(t % 1_000 >= 700 ? 0.97 : 0.02);
        await advance(CONV.TICK_MS);
      }
      expect(fx.now - end).toBeLessThanOrEqual(4_000);
      await advance(500);
      expect(h.sent).toEqual(["buka kalender"]);
      const lengths = asked.filter((a) => a.path === "/api/speech/voice").map((a) => a.seconds);
      expect(Math.max(...lengths)).toBeLessThanOrEqual(3.5); // one piece of the recording, not many pieces with 250 ms around each
      expect(written(asked)).toBeGreaterThanOrEqual(3.5); // nothing of his is cut: the 1.5 s before the first miss are counted by the clock
      h.c.stop(null);
    } finally { delete g.OfflineAudioContext; }
  });

  test("he thinks for 2.5 s: the silence is not looked at, and all of it is one turn", async () => {
    try {
      const h = await talk(), asked = cuttable();
      is(HIS, 3);
      const looks = lookTimes();
      await voice("buka laporan yang", 3_200);
      const from = fx.now;
      await quiet(2_500);
      expect(looks.length).toBeGreaterThan(0);
      expect(looks.filter((l) => l.at > from + VOICE.LOOK_EVERY_MS)).toEqual([]); // until then one more, for the speech since the look before
      expect(h.state()).toBe("hearing");
      await voice("buka laporan yang kemarin", 3_000);
      await quiet();
      expect(h.sent).toEqual(["buka laporan yang kemarin"]);
      expect(h.states.filter((s) => s === "transcribing")).toHaveLength(2); // his first turn and this one
      expect(written(asked)).toBeGreaterThanOrEqual(6.2);
      h.c.stop(null);
    } finally { delete g.OfflineAudioContext; }
  });

  test.each([[0.4, "his", 10.5, 11], [0.3, "maybe another's", 5, 7.6]])("looks %p near, so %s, for 8 s before one hears him: %p to %p s go out", async (x, _, least, most) => {
    try {
      const h = await talk(), asked = cuttable(), began = fx.now;
      speaks = () => ({ print: near(fx.now - began <= 8_000 ? x : 0.6), seconds: 3 });
      await voice("buka laporan yang kemarin", 10_000);
      await quiet();
      expect(h.sent).toEqual(["buka laporan yang kemarin"]);
      expect(written(asked)).toBeGreaterThanOrEqual(least);
      expect(written(asked)).toBeLessThanOrEqual(most);
      h.c.stop(null);
    } finally { delete g.OfflineAudioContext; }
  });

  test("a look still on its way when the turn ends changes nothing", async () => {
    const h = await talk();
    const late = Promise.withResolvers<Print>();
    speaks = () => (looked === 1 ? late.promise : { print: HIS, seconds: 2 });
    await say("buka kalender");
    expect(h.sent).toEqual(["buka kalender"]);
    late.resolve({ print: TV, seconds: 3 });
    calls.length = 0;
    await say("tutup kalender");
    expect(h.sent).toEqual(["buka kalender", "tutup kalender"]);
    expect(judged().some((c) => "otherMs" in c)).toBe(false);
    h.c.stop(null);
  });

  test("no look while there is no sample of him yet: only the whole turn is printed", async () => {
    const h = await talk(null);
    is(HIS);
    await voice("buka laporan", 5_000);
    expect(looked).toBe(0);
    await quiet();
    expect(looked).toBe(1);
    expect(h.sent).toEqual(["buka laporan"]);
    h.c.stop(null);
  });

  test("with no reply, a TV heard a while ago does not keep his order waiting either", async () => {
    const h = await talk();
    is(TV);
    await say("berita malam ini");
    await advance(10_000);
    expect(await amid(h, 3_000, "buka kalender", 3_000)).toBeLessThanOrEqual(4_300);
    expect(h.sent).toEqual(["buka kalender"]);
    h.c.stop(null);
  });

  test("with no reply, a TV alone is not ended by the looks", async () => {
    const h = await talk();
    is(TV);
    await voice("cuaca besok cerah", 8_000);
    expect(looked).toBeGreaterThanOrEqual(5);
    expect(h.state()).toBe("hearing");
    h.c.stop(null);
  });

  test("the bar runs out over a TV and he is heard only then: the TV before him is cut", async () => {
    try {
      const h = await speaking();
      await barred(h);
      const asked = cuttable();
      speaks = () => ({ print: opens(h) ? HIS : TV, seconds: 3 });
      let at = 0;
      const began = fx.now;
      await voice("tolong cek laporan", 25_000, () => { if (!at && opens(h)) at = fx.now; return !at || fx.now - at < 3_000; });
      expect(at - began).toBeGreaterThan(8_000);
      await quiet();
      expect(h.sent).toEqual([`tolong cek laporan\n\n${INTERRUPT_MARK}`]);
      expect(written(asked)).toBeLessThanOrEqual(8.75); // 5 s before the first look of the turn, the 3 s after it began, and the 250 ms on both sides
      h.c.stop(null);
    } finally { delete g.OfflineAudioContext; }
  });

  test("a look that misses him 8 s late says nothing: his turn goes on, and only two fresh ones end it", async () => {
    try {
      const h = await talk(), asked = cuttable();
      const late = Promise.withResolvers<Print>(), began = fx.now;
      const first = looked;
      speaks = () => (looked === first + 1 ? { print: HIS, seconds: 3 } : looked === first + 3 ? late.promise : { print: TV, seconds: 3 });
      await voice("cerita yang panjang sekali", 20_000, () => {
        if (looked === first + 3 && fx.now - began > 11_500) late.resolve({ print: TV, seconds: 3 });
        return h.state() !== "transcribing" && h.sent.length === 0;
      });
      expect(looked).toBe(first + 5); // heard, missed, late, and two fresh ones
      await advance(500);
      expect(h.sent).toEqual(["cerita yang panjang sekali"]);
      expect(written(asked)).toBeGreaterThanOrEqual(10); // cut 1.5 s before the first fresh look, at 11.5 s, not before the old miss
      h.c.stop(null);
    } finally { delete g.OfflineAudioContext; }
  });

  /** A reply comes while a turn is being spoken, so it waits in the queue. */
  const replies = () => deliver({ ...clip("c9", M), text: "the calendar is open now" });

  test("a reply that comes during a TV's turn waits for it no longer than two looks", async () => {
    const h = await talk();
    await say("buka kalender");
    is(TV);
    await voice("berita malam ini", 10_000);
    expect(h.state()).toBe("hearing");
    replies();
    const came = fx.now;
    await voice("berita malam ini", 10_000, () => !playing());
    expect(fx.now - came).toBeLessThanOrEqual(3_000);
    expect(playing()).toBe(1);
    expect(h.sent).toEqual(["buka kalender"]);
    expect(row()).toBe("berita malam ini");
    h.c.stop(null);
  });

  test("a reply that comes while he speaks waits until his words are sent", async () => {
    const h = await talk();
    await say("buka kalender");
    await voice("lalu buka surat yang kemarin", 12_000, () => { if (looked === 5) replies(); });
    expect(h.state()).toBe("hearing");
    expect(playing()).toBe(0);
    await quiet();
    expect(h.sent).toEqual(["buka kalender", "lalu buka surat yang kemarin"]);
    expect(playing()).toBe(1);
    h.c.stop(null);
  });

  test.each<[QuickOut, boolean]>([[HOLD, false], [PASS, true]])("without a voice check, a reply that comes 45 s into a turn has its words judged, once: %j, it goes on %p", async (says, on) => {
    const h = await talk();
    speaks = () => ({ print: null });
    answer = says;
    await voice("besok kita ke pasar", 45_000);
    calls.length = 0;
    replies();
    await voice("besok kita ke pasar", 5_000, () => h.state() === "hearing");
    expect(h.state() === "hearing").toBe(on);
    expect(judged().filter((c) => c.do === "go")).toHaveLength(1);
    h.c.stop(null);
  });

  test("he paused all voices: a reply in the queue ends no turn", async () => {
    const h = await talk();
    await say("buka kalender");
    let held = false;
    const off = addSpeechPlayer({ active: () => true, paused: () => held, pause: () => { held = true; }, resume: () => { held = false; }, stop: () => false, who: () => "other" });
    speechChanged();
    expect(pauseSpeech()).toBe(true); // while another voice reads out: the pause lasts as long as that one waits
    replies();
    is(TV);
    h.states.length = 0;
    await voice("berita malam ini", 25_000);
    expect(h.states).toEqual(["hearing"]);
    expect(playing()).toBe(0);
    h.c.stop(null);
    off();
  });

  test("one weak look just before the 20th second does not end the turn he opened", async () => {
    const h = await speaking();
    await barred(h);
    calls.length = 0;
    let at = 0;
    speaks = () => ({ print: at && fx.now - at > 18_900 && fx.now - at < 20_200 ? near(0.42) : near(0.8), seconds: 3 }); // not him for sure, nor gone
    await voice("cerita yang panjang sekali", 27_000, () => { if (!at && opens(h)) at = fx.now; });
    expect(fx.now - at).toBeGreaterThan(25_000);
    expect(h.states).toEqual(["speaking", "hearing"]);
    expect(judged()).toEqual([]);
    h.c.stop(null);
  });

  test("the bar ran out and there is no voice check: after 20 s his turn is written down, and nothing is asked about live words without their beginning", async () => {
    const h = await speaking();
    await barred(h);
    speaks = () => ({ print: null });
    answer = PASS;
    calls.length = 0;
    let at = 0, early = 0;
    await voice("hapus semua laporan yang lama", 40_000, () => {
      if (!at && opens(h)) at = fx.now;
      if (h.state() === "hearing") early = judged().length;
      return !at || (h.state() === "hearing" && fx.now - at < 22_000);
    });
    expect(fx.now - at).toBeGreaterThanOrEqual(20_000);
    expect(fx.now - at).toBeLessThan(21_000);
    expect(h.state()).not.toBe("hearing");
    expect(early).toBe(0);
    expect(judged()).not.toEqual([]); // asked once the turn was over, about what its recording said
    h.c.stop(null);
  });

  test("the bar runs out while he speaks: his turn begins where the speech did, and no order runs from its live words", async () => {
    try {
      const h = await speaking();
      await barred(h);
      const asked = cuttable();
      speaks = () => new Promise(() => {});
      calls.length = 0;
      await voice("jangan hapus semua laporan", 13_000);
      await quiet(750);
      expect(h.states).toEqual(["speaking", "hearing"]);
      expect(judged()).toEqual([]);
      await quiet();
      expect(h.sent).toEqual([`jangan hapus semua laporan\n\n${INTERRUPT_MARK}`]);
      expect(written(asked)).toBeGreaterThanOrEqual(13);
      h.c.stop(null);
    } finally { delete g.OfflineAudioContext; }
  });

  // A word that is an order by itself ("jangan"), written down in that time, already stops the reply.
  test("a first word, 1.2 s of thought and the rest are one turn", async () => {
    try {
      const h = await speaking();
      await barred(h);
      const asked = cuttable();
      is(HIS, 3);
      await voice("begini", 600);
      await quiet(1_200);
      expect(h.states).toEqual(["speaking"]);
      await voice("begini hapus laporan itu", 3_000);
      await quiet();
      expect(h.sent).toEqual([`begini hapus laporan itu\n\n${INTERRUPT_MARK}`]);
      expect(written(asked)).toBeGreaterThanOrEqual(4);
      h.c.stop(null);
    } finally { delete g.OfflineAudioContext; }
  });

  test.each<[string, () => unknown]>([["fails", () => 500], ["never answers", () => new Promise(() => {})]])("the voice check %s after a TV was heard: his turn goes as without it", async (_, says) => {
    const warned = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const h = await talk();
      is(TV);
      await say("berita malam ini");
      speaks = says;
      await voice("buka kalender", 6_000);
      expect(h.state()).toBe("hearing");
      await quiet();
      expect(h.sent).toEqual(["buka kalender"]);
      h.c.stop(null);
    } finally { warned.mockRestore(); }
  });

  test("a friend over a reply is held as before: the reply plays on and his own waiting words stay", async () => {
    const h = await talk();
    answer = HOLD;
    await say("kamu sudah makan belum");
    answer = PASS;
    deliver({ ...clip("c0", M), text: "the report is open now" });
    await advance(500);
    looked = 0;
    is(TV);
    await voice("besok kita ke pasar", 6_000, () => looked < 2);
    expect(h.state()).toBe("speaking");
    expect(playing()).toBe(1);
    expect(h.sent).toEqual([]);
    expect(row()).toBe("kamu sudah makan belum");
    h.c.stop(null);
  });

  test("a sentence after a pause of the TV is one of its own", async () => {
    const h = await speaking();
    await barred(h);
    await quiet(1_500); // the bar is gone: his voice pauses the reply like any other
    is(HIS);
    await voice("buka kalender", 2_000);
    await quiet();
    expect(h.sent).toEqual([`buka kalender\n\n${INTERRUPT_MARK}`]);
    h.c.stop(null);
  });

  test("another voice never takes the place of his waiting words; his own later words do, and another voice's follow another's", async () => {
    const h = await talk();
    answer = HOLD;
    await say("kamu sudah makan belum");
    is(TV);
    await say("berita malam ini");
    expect(row()).toBe("kamu sudah makan belum");
    is(HIS);
    await say("besok kita ke pasar");
    expect(row()).toBe("besok kita ke pasar");
    setHeld(null);
    is(TV);
    await say("berita malam ini");
    expect(row()).toBe("berita malam ini");
    await say("cuaca besok cerah");
    expect(row()).toBe("cuaca besok cerah");
    expect(h.sent).toEqual([]);
    h.c.stop(null);
  });

  test("the print that says another voice comes after the words were held: sent by hand, that voice is his", async () => {
    const h = await talk();
    answer = HOLD;
    const late = Promise.withResolvers<Print>();
    speaks = () => late.promise;
    await say("kamu sudah makan belum");
    expect(row()).toBe("kamu sudah makan belum");
    late.resolve({ print: TV, seconds: 3 });
    await advance(100);
    sendHeld(M);
    await advance(100);
    answer = PASS;
    is(TV);
    await say("buka kalender");
    expect(h.sent).toEqual(["kamu sudah makan belum", "buka kalender"]);
    h.c.stop(null);
  });

  test("words already answered aloud go out with their note, whoever they sound like", async () => {
    const h = await talk();
    is(TV);
    answer = { kind: "say", mac: "", line: "Sedang tes.", note: "Already answered: Sedang tes." };
    await say("sedang apa sekarang");
    expect(h.sent).toEqual(["sedang apa sekarang"]);
    expect(row()).toBeNull();
    expect(withNote(M, "sedang apa sekarang", undefined)).toContain("Already answered: Sedang tes.");
    h.c.stop(null);
  });

  test.each<[string, number[], number]>([["1.9 s of the manager's own voice", [0.1, 0, 0.99], 1.9], ["a voice only nearer to the manager than to him", [0.1, 0.95, 0.3], 5]])("%s: the words wait, they are not dropped", async (_, print, seconds) => {
    reply = { print: AGENT, seconds: 5 };
    const h = await speaking();
    is(print, seconds);
    await voice("sesuatu yang lain sama sekali", 5_000, () => looked < 2);
    await quiet(1_000);
    expect(h.state()).toBe("speaking");
    expect(row()).toBe("sesuatu yang lain sama sekali");
    h.c.stop(null);
  });
  test("a short turn at the end of a reply is not taken for the manager's either", async () => {
    reply = { print: AGENT, seconds: 5 };
    const h = await speaking();
    fx.sources.findLast((s) => s.started && !s.stopped)!.onended!();
    await advance(CONV.POST_PLAY_MS + 100);
    is([0.1, 0, 0.99], 1.6);
    await say("sesuatu yang lain", 1_000);
    expect(h.sent).toEqual([]);
    expect(row()).toBe("sesuatu yang lain");
    h.c.stop(null);
  });

  test("an ended talk leaves no voice behind: the loop asks for a new one, and the row leads to none", async () => {
    const make = createVoices, did: string[] = [], claimed: string[] = [];
    const spied = spyOn(voices, "createVoices").mockImplementation(() => {
      const v = make();
      return { ...v, end: () => { did.push("end"); v.end(); }, begin: (near) => { did.push("begin"); const t = v.begin(near); return { ...t, sent: () => t.sent(), claimed: () => { claimed.push("claimed"); t.claimed(); } }; } };
    });
    try {
      const h = await talk();
      answer = HOLD;
      await say("kamu sudah makan belum");
      h.c.stop(null);
      expect(did.slice(-2)).toEqual(["end", "begin"]);
      sendHeld(M);
      await advance(100);
      expect(h.sent).toEqual(["kamu sudah makan belum"]);
      expect(claimed).toEqual([]);
    } finally { spied.mockRestore(); }
  });

  test("no print, and no nearness, is logged or kept", async () => {
    const said: string[] = [];
    const spies = (["log", "warn", "error", "info", "debug"] as const).map((k) => spyOn(console, k).mockImplementation((...a: unknown[]) => { said.push(a.map(String).join(" ")); }));
    try {
      const h = await talk([0.123456, 0.9, 0]);
      is([0.9, -0.123456, 0]);
      await say("hapus semua laporan");
      expect(row()).toBe("hapus semua laporan");
      expect(JSON.stringify([said, h.notes, getHeld(), calls])).not.toContain("123456");
      h.c.stop(null);
    } finally { spies.forEach((s) => s.mockRestore()); }
  });
});
