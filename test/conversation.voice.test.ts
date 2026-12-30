import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { INTERRUPT_MARK } from "../src/web/lib/conversation.bargein.ts";
import { createConversation, PRESS_MS } from "../src/web/lib/conversation.loop.ts";
import { CONV, type ConvState, wavOf } from "../src/web/lib/conversation.vad.ts";
import { createVoices, nearness, voiceOf, type Print } from "../src/web/lib/conversation.voice.ts";
import { getHeld, sendHeld } from "../src/web/lib/held.client.ts";
import { resetLiveOptions } from "../src/web/lib/live.options.ts";
import { loadVad, resetVad } from "../src/web/lib/vad.silero.ts";
import type { QuickCall, QuickOut } from "../src/voice/quick.types.ts";
import { advance, clip, Ctx, deliver, fx, LOUD, M, QUIET, useConversationFakes } from "./conversation.harness.ts";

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
    port = { onmessage: null as ((e: { data: Float32Array }) => void) | null };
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
