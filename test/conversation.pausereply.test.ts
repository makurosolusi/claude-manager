import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { BARGE, INTERRUPT_MARK } from "../src/web/lib/conversation.bargein.ts";
import { createConversation, PRESS_MS } from "../src/web/lib/conversation.loop.ts";
import { CONV, CONV_SAY, type ConvState } from "../src/web/lib/conversation.vad.ts";
import { getHeld } from "../src/web/lib/held.client.ts";
import { LIVE_FALLBACK } from "../src/web/lib/live.fallback.ts";
import { resetLiveOptions } from "../src/web/lib/live.options.ts";
import type { VoiceEvent } from "../src/web/lib/voice.browser.ts";
import { pauseSpeech, resetSpeechStop, resumeSpeech } from "../src/web/lib/voice.stop.ts";
import type { QuickCall, QuickOut } from "../src/voice/quick.types.ts";
import { advance, allReleased, Ctx, deliver, fx, LOUD, M, openMic, QUIET, recording, useConversationFakes } from "./conversation.harness.ts";

// T-2488: a voice over a spoken reply pauses it; it plays on by itself unless the owner said something to the manager.

useConversationFakes();

const PASS: QuickOut = { kind: "pass", mac: "" };
const HOLD: QuickOut = { kind: "hold", mac: "" };
const g = globalThis as Record<string, unknown>;
const gains: { value: number }[] = [];
let told = 0;
let answer: QuickOut = PASS;
let writes = 0;

beforeEach(() => {
  fx.settings = [{ key: "speech.cues.set", value: "soft" }];
  gains.length = told = writes = 0;
  answer = PASS;
  resetSpeechStop(async () => { told++; });
  Object.assign(Ctx.prototype, { createGain: () => { const gain = { value: 1 }; gains.push(gain); return { gain, connect() {} }; } });
  Object.defineProperty(Ctx.prototype, "currentTime", { configurable: true, get: () => fx.now / 1000 });
  const inner = g.fetch as typeof fetch;
  g.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url === "/api/speech/transcribe") writes++;
    if (url !== "/api/quick") return inner(input as string, init);
    const c = JSON.parse(String(init!.body)) as QuickCall;
    return new Response(JSON.stringify(c.do === "go" || c.do === "more" ? answer : PASS), { headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
});
afterEach(() => { for (const k of ["createGain", "currentTime"]) delete (Ctx.prototype as unknown as Record<string, unknown>)[k]; });

const part = (seq: number, more: Partial<VoiceEvent> & { quick?: boolean } = {}): VoiceEvent =>
  ({ type: "voice", id: `c${seq}`, text: `piece ${seq} the build passed and the release is ready`, at: 1, managerId: M, turn: "t1", seq, ...more });
const over = (seq: number) => part(seq, { id: `e${seq}`, text: "", end: true });
const playing = () => fx.sources.filter((s) => s.started && !s.stopped);
const finish = async () => { const s = fx.sources.at(-1)!; s.stopped = true; s.onended!(); await advance(0); };

/** Speaks `text` for `ms`, recorded in slices so the live words come. */
async function speech(text: string, ms: number): Promise<void> {
  fx.transcript = text;
  fx.level = LOUD;
  for (let t = 0; t < ms; t += 250) { fx.recs.at(-1)!.ondataavailable?.({ data: new Blob(["v"]) }); await advance(250); }
  fx.level = QUIET;
}
const SENTENCE_MS = CONV.SPEECH_START_MS + LIVE_FALLBACK.firstMs + 1_500;

/** A conversation past its first turn (sent, with live words unless `live` is false), its reply's first clip playing; nothing he says now is his by a press. */
async function speaking(o: { live?: boolean; says?: string } = {}) {
  resetLiveOptions();
  fx.liveHere = "ready";
  const sent: string[] = [], states: ConvState[] = [], notes: (string | null)[] = [];
  const c = createConversation({ managerId: M, working: () => false, onNote: (n) => notes.push(n), onState: (s) => states.push(s),
    ...(o.live === false ? {} : { onLive: () => {} }), send: async (t) => { sent.push(t); return true; } });
  c.start();
  await advance(500);
  await speech("hello there", SENTENCE_MS);
  await advance(CONV.END_SILENCE_MS + 500);
  expect(sent).toEqual(["hello there"]);
  await advance(PRESS_MS);
  sent.length = 0;
  deliver(part(0, o.says ? { text: o.says } : {}));
  deliver(part(1));
  await advance(500);
  expect(states.at(-1)).toBe("speaking");
  expect(playing()).toHaveLength(1);
  writes = 0;
  const from = fx.now - 500;
  return { c, sent, states, notes, from, state: () => states.at(-1) };
}
/** Runs the clock in ticks until `until` holds, at most `max` ms; how long it took. */
async function wait(until: () => boolean, max = 10_000): Promise<number> {
  const t0 = fx.now;
  while (!until() && fx.now - t0 < max) await advance(CONV.TICK_MS);
  expect(until()).toBe(true);
  return fx.now - t0;
}

describe("a voice over a reply", () => {
  test("case 1: a friend's sentence pauses it, is held, and it plays on 0.3 s back; nothing sent, the host never told", async () => {
    const h = await speaking();
    answer = HOLD;
    const speak = speech("besok kita makan di mana", SENTENCE_MS);
    await wait(() => h.state() === "hearing");
    const at = (fx.now - h.from) / 1000;
    expect(playing()).toHaveLength(0);
    await speak;
    await wait(() => h.state() === "speaking");
    expect(getHeld()?.text).toBe("besok kita makan di mana");
    expect(h.sent).toEqual([]);
    expect(told).toBe(0);
    expect(playing()).toHaveLength(1);
    expect(Math.abs(fx.sources.at(-1)!.from - (Math.min(at, 1) - BARGE.RESUME_BACK_S))).toBeLessThan(0.06);
    h.c.stop();
    expect(allReleased()).toBe(true);
  });

  test("the words that wait in the row, said again over it and judged hold: it plays on, nothing sent, the row stays", async () => {
    const h = await speaking();
    answer = HOLD;
    for (let i = 0; i < 2; i++) {
      await speech("besok kita makan di mana", SENTENCE_MS);
      await wait(() => h.state() === "speaking");
      await advance(BARGE.AGAIN_QUIET_MS[0]! + 500);
      expect(getHeld()?.text).toBe("besok kita makan di mana");
      expect(playing()).toHaveLength(1);
    }
    expect(h.states.filter((s) => s === "hearing")).toHaveLength(3); // his first turn, then twice over the reply
    expect(h.sent).toEqual([]);
    expect(told).toBe(0);
    h.c.stop();
  });

  test("case 2: his order over it goes out once, marked; the reply is gone and the host told once", async () => {
    const h = await speaking();
    await speech("tunda rilis sampai besok", SENTENCE_MS);
    await advance(CONV.END_SILENCE_MS + 1000);
    expect(h.sent).toEqual([`tunda rilis sampai besok\n\n${INTERRUPT_MARK}`]);
    expect(told).toBe(1);
    expect(playing()).toHaveLength(0);
    expect(fx.sources).toHaveLength(1);
  });

  test("case 3: a long ringtone without words pauses it for about 4 s; it plays on and is not paused again while it rings", async () => {
    const h = await speaking();
    for (let i = 2; i < 6; i++) deliver(part(i)); // enough reply to last through it
    fx.transcript = "";
    fx.level = LOUD;
    await wait(() => h.state() === "hearing", 1000);
    const paused = await wait(() => h.state() === "speaking");
    expect(paused).toBeLessThanOrEqual(BARGE.NO_WORDS_MS + 200);
    const before = h.states.length;
    await advance(3000);
    expect(h.states.slice(before)).not.toContain("hearing");
    expect(h.sent).toEqual([]);
    expect(told).toBe(0);
    // Once it was quiet, a new voice pauses it as before.
    fx.level = QUIET;
    await advance(BARGE.AGAIN_QUIET_MS[0] +BARGE.GIVE_UP_MS);
    fx.level = LOUD;
    await wait(() => h.state() === "hearing", 1000);
  });

  test("case 4: a ding of a second without words pauses it for under 2 s", async () => {
    const h = await speaking();
    fx.transcript = "";
    fx.level = LOUD;
    await wait(() => h.state() === "hearing", 1000);
    await advance(300);
    fx.level = QUIET;
    expect(await wait(() => h.state() === "speaking")).toBeLessThan(1700);
    expect(told).toBe(0);
  });

  test("case 6: a quick answer to his question is heard first; the paused reply never comes back and the host is not told to stop it", async () => {
    const h = await speaking();
    answer = { kind: "say", mac: "", note: "Already answered by voice: jam tiga" };
    await speech("jam berapa sekarang", 1000);
    expect(h.state()).toBe("hearing");
    deliver(part(0, { id: "q0", turn: "q", text: "jam tiga", quick: true }));
    deliver(part(2)); // late, of the old reply
    await speech("jam berapa sekarang", 1500);
    await wait(() => h.state() === "speaking");
    expect(h.sent).toHaveLength(1);
    expect(told).toBe(0);
    expect(fx.fetched.filter((u) => u.startsWith("/api/voice/clip/")).at(-1)).toContain("q0");
    expect(fx.sources.at(-1)!.from).toBe(0);
    const n = fx.sources.length;
    deliver(part(1, { id: "qe", turn: "q", text: "", end: true, quick: true }));
    await finish();
    await advance(1000);
    expect(fx.sources).toHaveLength(n);
  });

  test("case 6, answer before its clip: the host is still not told, as that would stop the answer", async () => {
    const h = await speaking();
    answer = { kind: "say", mac: "", note: "Already answered by voice: jam tiga" };
    await speech("jam berapa sekarang", SENTENCE_MS);
    await wait(() => h.sent.length === 1);
    expect(h.sent[0]).toContain(INTERRUPT_MARK);
    expect(told).toBe(0);
    deliver(part(0, { id: "q0", turn: "q", text: "jam tiga", quick: true }));
    await advance(500);
    expect(h.state()).toBe("speaking");
    expect(fx.fetched.filter((u) => u.startsWith("/api/voice/clip/")).at(-1)).toContain("q0");
  });

  test("cases 7 and 8: clips and the end that came while paused play after it, in order, each once; then his turn, with its tone", async () => {
    const h = await speaking();
    fx.transcript = "";
    fx.level = LOUD;
    await wait(() => h.state() === "hearing", 1000);
    deliver(part(2));
    deliver(part(3));
    deliver(over(4));
    fx.level = QUIET;
    await wait(() => h.state() === "speaking");
    await advance(0);
    expect(fx.sources.at(-1)!.from).toBeGreaterThan(0); // the paused clip
    for (let i = 0; i < 3; i++) { await finish(); expect(playing()).toHaveLength(1); expect(fx.sources.at(-1)!.from).toBe(0); }
    await finish();
    expect(fx.sources).toHaveLength(5);
    expect(fx.fetched.filter((u) => u.startsWith("/api/voice/clip/")).map((u) => u.match(/c\d/)![0])).toEqual(["c0", "c1", "c2", "c3"]);
    await advance(1000);
    expect(h.state()).toBe("listening");
    expect(told).toBe(0);
  });

  test("case 10: the reply's own words heard back play it on; nothing is sent", async () => {
    const h = await speaking();
    await speech("the build passed and the release", SENTENCE_MS);
    await wait(() => h.state() === "speaking");
    expect(h.sent).toEqual([]);
    expect(getHeld()).toBeNull();
    expect(told).toBe(0);
  });

  test("case 11: without live words the usual 3 s of quiet end the turn; then it plays on, or his words go out", async () => {
    const h = await speaking({ live: false });
    fx.transcript = "";
    fx.level = LOUD;
    await advance(5000); // a long sound is not cut off: it may be a long sentence
    expect(h.state()).toBe("hearing");
    fx.level = QUIET;
    expect(await wait(() => h.state() === "speaking")).toBeGreaterThanOrEqual(CONV.END_SILENCE_MS - CONV.TICK_MS);
    fx.transcript = "tunda rilis";
    fx.level = LOUD;
    await advance(1500);
    fx.level = QUIET;
    await advance(CONV.END_SILENCE_MS + 500);
    expect(h.sent).toEqual([`tunda rilis\n\n${INTERRUPT_MARK}`]);
    expect(told).toBe(1);
  });
});

describe("stop", () => {
  /** A sound just long enough to duck the reply, and what it is written down as. */
  const brief = async (text: string) => { fx.transcript = text; fx.level = LOUD; await advance(BARGE.TRIGGER_MS + 3 * CONV.TICK_MS); fx.level = QUIET; };

  test("case 5: a short stop stops the reply, tells the host once and goes on listening", async () => {
    const h = await speaking();
    await brief("Stop.");
    await advance(BARGE.GIVE_UP_MS + 500);
    expect(playing()).toHaveLength(0);
    expect(told).toBe(1);
    expect(h.state()).toBe("listening");
    expect(openMic()).not.toBeNull();
    expect(h.sent).toEqual([]);
    await speech("lanjut yang kedua", SENTENCE_MS);
    await advance(CONV.END_SILENCE_MS + 500);
    expect(h.sent).toEqual([`lanjut yang kedua\n\n${INTERRUPT_MARK}`]);
  });

  test("any other short sound leaves the reply playing, ducked only until it is written down", async () => {
    const h = await speaking();
    let release = () => {};
    fx.transcribeGate = new Promise<void>((res) => { release = res; });
    await brief("hm");
    await advance(BARGE.GIVE_UP_MS);
    expect(gains.at(-1)!.value).toBe(BARGE.DUCK);
    expect(writes).toBe(1);
    release();
    await advance(CONV.TICK_MS);
    expect(gains.at(-1)!.value).toBe(1);
    expect(h.state()).toBe("speaking");
    expect(told).toBe(0);
  });

  test("a slow answer gives the volume back after STOP_CHECK_MS, and a late stop still stops; no second check meanwhile", async () => {
    const h = await speaking();
    let release = () => {};
    fx.transcribeGate = new Promise<void>((res) => { release = res; });
    await brief("stop");
    await advance(BARGE.GIVE_UP_MS + BARGE.STOP_CHECK_MS);
    expect(gains.at(-1)!.value).toBe(1);
    await brief("stop");
    await advance(BARGE.GIVE_UP_MS);
    expect(writes).toBe(1);
    release();
    await advance(500);
    expect(h.state()).toBe("listening");
    expect(told).toBe(1);
  });

  test("a check the service fails leaves the reply playing at full volume", async () => {
    const h = await speaking();
    fx.transcribeFail = { error: "down", code: "failed" };
    await brief("stop");
    await advance(BARGE.GIVE_UP_MS + 500);
    expect(gains.at(-1)!.value).toBe(1);
    expect(h.state()).toBe("speaking");
  });

  test("case 5: a drawn-out stop that paused the reply stops it, also when the reply said that word itself; the conversation goes on", async () => {
    const h = await speaking({ says: "the tests, selesai, all pass" });
    fx.transcript = "selesai";
    fx.level = LOUD;
    await wait(() => h.state() === "hearing", 1000);
    fx.level = QUIET;
    await advance(CONV.END_SILENCE_MS + 500);
    expect(h.state()).toBe("listening");
    expect(told).toBe(1);
    expect(fx.sources).toHaveLength(1);
    // With no reply it ends the conversation, as ever.
    await speech("stop", 1000);
    await advance(CONV.END_SILENCE_MS + 500);
    expect(h.state()).toBe("off");
    expect(h.notes.at(-1)).toBe(CONV_SAY.words);
  });
});

describe("case 9: ended or paused while the reply is paused", () => {
  async function heldReply() {
    const h = await speaking();
    fx.level = LOUD;
    await wait(() => h.state() === "hearing", 1000);
    return h;
  }

  test("End: no clip and no mic is left", async () => {
    const h = await heldReply();
    h.c.stop();
    fx.level = QUIET;
    await advance(10_000);
    expect(playing()).toHaveLength(0);
    expect(allReleased()).toBe(true);
    expect(h.state()).toBe("off");
  });

  test("manager jeda, by voice or its button: the reply is cut and only the pause's mic is open", async () => {
    for (const how of ["voice", "button"]) {
      told = 0;
      const h = await heldReply();
      if (how === "button") h.c.pause();
      fx.transcript = "manager jeda";
      fx.level = QUIET;
      await advance(CONV.END_SILENCE_MS + 1000);
      expect(h.state()).toBe("paused");
      expect(playing()).toHaveLength(0);
      expect(told).toBe(1);
      expect(fx.streams.filter((s) => !s.tracks[0]!.stopped)).toHaveLength(1);
      expect(h.sent).toEqual([]);
      h.c.stop();
      fx.sources.length = 0;
    }
  });

  test("the pause-voice key: the reply waits, silent and with nothing recorded, until he goes on", async () => {
    const h = await heldReply();
    expect(pauseSpeech()).toBe(true);
    fx.transcript = "";
    fx.level = QUIET;
    await advance(5000);
    expect(playing()).toHaveLength(0);
    expect(recording()).toEqual([]);
    expect(resumeSpeech()).toBe(true);
    await advance(0);
    expect(h.state()).toBe("speaking");
    expect(playing()).toHaveLength(1);
    expect(fx.sources.at(-1)!.from).toBeGreaterThan(0);
  });
});
