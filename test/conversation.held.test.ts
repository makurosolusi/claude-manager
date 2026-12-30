import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { INTERRUPT_MARK } from "../src/web/lib/conversation.bargein.ts";
import { SENT_CUE } from "../src/web/lib/conversation.cue.ts";
import { createConversation, PRESS_MS, SEND_FAILED, TAIL_MS } from "../src/web/lib/conversation.loop.ts";
import { JUDGE_MS } from "../src/web/lib/conversation.quick.ts";
import { CONV, type ConvState } from "../src/web/lib/conversation.vad.ts";
import { getHeld, HELD_MS, sendHeld } from "../src/web/lib/held.client.ts";
import { LIVE_FALLBACK } from "../src/web/lib/live.fallback.ts";
import { resetLiveOptions } from "../src/web/lib/live.options.ts";
import { withNote } from "../src/web/lib/quick.client.ts";
import type { VoiceEvent } from "../src/web/lib/voice.browser.ts";
import { stopAllSpeech } from "../src/web/lib/voice.stop.ts";
import type { QuickCall, QuickOut } from "../src/voice/quick.types.ts";
import { advance, clip, deliver, fx, LOUD, M, openMic, QUIET, recordTones, useConversationFakes } from "./conversation.harness.ts";

// T-2469: words that are not meant for the manager are not sent; they wait as the row "Heard, not sent".

useConversationFakes();

const PASS: QuickOut = { kind: "pass", mac: "" };
const HOLD: QuickOut = { kind: "hold", mac: "" };
type Answer = QuickOut | "hang" | number | Promise<QuickOut>;
const calls: QuickCall[] = [];
/** The answers to go and more, in order; `rest` once they are used up. "hang" never answers; a number is an HTTP status. */
let answers: Answer[] = [];
let rest: Answer = PASS;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const g = globalThis as Record<string, unknown>;
let tones: ReturnType<typeof recordTones>;

beforeEach(() => {
  calls.length = 0;
  answers = [];
  rest = PASS;
  tones = recordTones();
  const inner = g.fetch as typeof fetch;
  g.fetch = (async (input: unknown, init?: RequestInit) => {
    if (String(input) !== "/api/quick") return inner(input as string, init);
    const c = JSON.parse(String(init!.body)) as QuickCall;
    calls.push(c);
    if (c.do !== "go" && c.do !== "more") return json(PASS);
    const a = answers.shift() ?? rest;
    if (a === "hang") return new Promise<Response>(() => {});
    return typeof a === "number" ? json({ error: "no" }, a) : json(await a);
  }) as typeof fetch;
});
afterEach(() => tones.restore());

const asked = () => calls.filter((c) => c.do === "go").map((c) => c.text);
const sentTones = () => tones.hz.filter((hz) => hz === SENT_CUE.hz[0]).length;

/** `live: false`: no words come while he speaks, only the final ones. */
async function talk(o: { live?: boolean; name?: string | null; working?: () => boolean; send?: () => Promise<boolean | { failed: string }>; gate?: boolean } = {}) {
  resetLiveOptions();
  fx.liveHere = "ready";
  const sent: string[] = [];
  const states: ConvState[] = [];
  const notes: (string | null)[] = [];
  const c = createConversation({ managerId: M, working: o.working ?? (() => false), name: () => o.name ?? null, onNote: (n) => notes.push(n), onState: (s) => states.push(s),
    ...(o.live === false ? {} : { onLive: () => {} }),
    send: async (t) => { const n = withNote(M, t, undefined); sent.push(n ? `${t}\n\n[${n}]` : t); return o.send ? o.send() : true; } });
  c.start();
  await advance(0); // what start reads, before the clock moves
  await advance(500); // the "your turn" tone, then the mic
  const speak = async (text: string, ms: number = CONV.SPEECH_START_MS + LIVE_FALLBACK.firstMs + 1_000) => {
    fx.transcript = text;
    fx.level = LOUD;
    for (let t = 0; t < ms; t += 500) { fx.recs.at(-1)!.ondataavailable?.({ data: new Blob(["v"]) }); await advance(500); }
    fx.level = QUIET;
  };
  /** A whole turn: he speaks and is silent until it is over. */
  const say = async (text: string) => { await speak(text); await advance(CONV.END_SILENCE_MS + 500); };
  return { c, sent, states, notes, speak, say, state: () => states.at(-1) };
}
/** Past the press on start, with nothing sent: from here every turn needs a verdict. */
async function later(o: Parameters<typeof talk>[0] = {}) {
  const h = await talk(o);
  await advance(PRESS_MS + 500);
  return h;
}

describe("held", () => {
  test("a second turn that is not for the manager: nothing sent, the row, no sent tone, the mic open", async () => {
    const h = await talk();
    await h.say("buka laporan kemarin");
    expect(h.sent).toEqual(["buka laporan kemarin"]);
    expect(sentTones()).toBe(1);
    h.c.stop(null);
    calls.length = 0;
    const two = await later();
    rest = HOLD;
    await two.say("kamu sudah makan siang belum");
    expect(two.sent).toEqual([]);
    expect(getHeld()).toMatchObject({ managerId: M, text: "kamu sudah makan siang belum" });
    expect(sentTones()).toBe(1);
    expect(two.state()).toBe("listening");
    expect(openMic()).not.toBeNull();
    // Judged while he spoke: not asked again at the end.
    expect(asked()).toEqual(["kamu sudah makan siang belum"]);
    expect(two.notes.at(-1)).toBeNull();
    two.c.stop(null);
  });

  test("a first turn uses the press up, the second one is judged", async () => {
    const h = await talk();
    rest = HOLD;
    await h.speak("satu dua tiga", 1_000);
    await advance(CONV.END_SILENCE_MS + 500);
    await h.speak("mau kopi atau teh", 1_000); // still within 10 s after start
    await advance(CONV.END_SILENCE_MS + 500);
    expect(h.sent).toEqual(["satu dua tiga"]);
    expect(getHeld()?.text).toBe("mau kopi atau teh");
    h.c.stop(null);
  });

  test("words within 10 s after start are sent whatever the verdict", async () => {
    const h = await talk();
    rest = HOLD;
    await advance(5_000);
    await h.say("kamu sudah makan siang belum");
    expect(h.sent).toEqual(["kamu sudah makan siang belum"]);
    expect(getHeld()).toBeNull();
    h.c.stop(null);
  });

  test("a turn without words does not use the press up", async () => {
    const h = await talk();
    rest = HOLD;
    fx.level = LOUD; await advance(CONV.SPEECH_START_MS + 50); // a cough
    fx.level = QUIET; await advance(CONV.END_SILENCE_MS + 200);
    await h.say("mau kopi atau teh");
    expect(h.sent).toEqual(["mau kopi atau teh"]);
    h.c.stop(null);
  });

  test("nothing said for 10 s after start: the press has lapsed", async () => {
    const h = await later();
    rest = HOLD;
    await h.say("mau kopi atau teh");
    expect(h.sent).toEqual([]);
    expect(getHeld()?.text).toBe("mau kopi atau teh");
    h.c.stop(null);
  });

  test("words with the manager's name are sent; without a known name they are held", async () => {
    rest = HOLD;
    for (const [name, sent] of [["Amel", ["Amel, buka laporan"]], [null, []]] as const) {
      const h = await later({ name });
      await h.say("Amel, buka laporan");
      expect(h.sent).toEqual([...sent]);
      expect(getHeld()?.text ?? null).toBe(name ? null : "Amel, buka laporan");
      h.c.stop(null);
    }
  });

  test.each([404, 500])("/api/quick answers %p: sent as today, asked once", async (status) => {
    const h = await later();
    rest = status;
    await h.say("mau kopi atau teh");
    expect(h.sent).toEqual(["mau kopi atau teh"]);
    expect(asked()).toHaveLength(1);
    h.c.stop(null);
  });

  test("nobody judged it in time: sent", async () => {
    const h = await later();
    rest = { ...PASS, late: true };
    await h.say("mau kopi atau teh");
    expect(h.sent).toEqual(["mau kopi atau teh"]);
    expect(asked()).toHaveLength(1);
    h.c.stop(null);
  });

  test("the first half is held, he speaks on, the whole passes: sent whole", async () => {
    const h = await later();
    answers = [HOLD, PASS];
    await h.speak("jadi kemarin itu");
    await advance(1_000);
    expect(asked()).toEqual(["jadi kemarin itu"]);
    await h.speak("jadi kemarin itu laporannya salah, perbaiki");
    await advance(CONV.END_SILENCE_MS + 500);
    expect(h.sent).toEqual(["jadi kemarin itu laporannya salah, perbaiki"]);
    expect(getHeld()).toBeNull();
    h.c.stop(null);
  });

  test("the first half passes, the whole is held: held whole", async () => {
    const h = await later();
    answers = [PASS, HOLD];
    await h.speak("buka laporan");
    await advance(1_000);
    await h.speak("buka laporan kata dia tadi di telepon");
    await advance(CONV.END_SILENCE_MS + 500);
    expect(h.sent).toEqual([]);
    expect(getHeld()?.text).toBe("buka laporan kata dia tadi di telepon");
    h.c.stop(null);
  });

  test("steps began, he speaks on and it would be held: his words go with the note", async () => {
    const h = await later();
    let answer!: (o: QuickOut) => void;
    answers = [new Promise<QuickOut>((r) => { answer = r; }), "hang"];
    rest = HOLD;
    await h.speak("buka Safari");
    await advance(1_000);
    fx.level = LOUD; await advance(500);
    answer({ kind: "steps", mac: "Studio", line: 'app "Safari"', did: [], more: true });
    await advance(100);
    fx.level = QUIET; await advance(CONV.END_SILENCE_MS + 500);
    expect(h.sent).toHaveLength(1);
    expect(h.sent[0]).toContain("Already being done on his Mac (Studio)");
    expect(getHeld()).toBeNull();
    h.c.stop(null);
  });

  test("held while the manager works on an earlier message: adding again, and its reply still plays", async () => {
    let busy = true;
    const h = await later({ working: () => busy });
    await h.say("buka laporan kemarin");
    expect(h.state()).toBe("adding");
    rest = HOLD;
    await h.say("mau kopi atau teh");
    expect(h.sent).toEqual(["buka laporan kemarin"]);
    expect(h.state()).toBe("adding");
    expect(openMic()).not.toBeNull();
    deliver(clip("c1", M));
    await advance(100);
    expect(h.state()).toBe("speaking");
    expect(fx.sources[0]!.started).toBe(true);
    busy = false;
    h.c.stop(null);
  });
});

describe("no live words", () => {
  test("asked once with the final words; hold: held", async () => {
    const h = await later({ live: false });
    rest = HOLD;
    await h.say("mau kopi atau teh");
    expect(asked()).toEqual(["mau kopi atau teh"]);
    expect(h.sent).toEqual([]);
    expect(getHeld()?.text).toBe("mau kopi atau teh");
    expect(sentTones()).toBe(0);
    h.c.stop(null);
  });

  test("no answer: sent after 1.5 s, not before", async () => {
    const h = await later({ live: false });
    rest = "hang";
    await h.speak("mau kopi atau teh");
    while (h.state() !== "sending") await advance(CONV.TICK_MS);
    await advance(JUDGE_MS - 2 * CONV.TICK_MS);
    expect(h.sent).toEqual([]);
    await advance(3 * CONV.TICK_MS);
    expect(h.sent).toEqual(["mau kopi atau teh"]);
    expect(calls.map((c) => c.do)).toContain("leave");
    h.c.stop(null);
  });

  test("a pressed turn and one with the name are never asked", async () => {
    const h = await talk({ live: false, name: "Amel" });
    await h.say("mau kopi atau teh");
    await advance(PRESS_MS);
    await h.say("buka laporan, Amel");
    expect(h.sent).toHaveLength(2);
    expect(asked()).toEqual([]);
    h.c.stop(null);
  });

  test("the answer is an order: it runs and nothing is sent", async () => {
    const h = await later({ live: false });
    answers = [{ kind: "steps", mac: "Studio", did: ['app "Safari"'], more: false }];
    await h.say("buka Safari");
    expect(h.sent).toEqual([]);
    expect(getHeld()).toBeNull();
    expect(h.state()).toBe("listening");
    h.c.stop(null);
  });

  test("the talk is ended before the verdict: the words stay in the row", async () => {
    const h = await later({ live: false });
    rest = "hang";
    await h.speak("mau kopi atau teh");
    while (h.state() !== "sending") await advance(CONV.TICK_MS);
    h.c.stop(null);
    await advance(JUDGE_MS + 100);
    expect(h.sent).toEqual([]);
    expect(getHeld()?.text).toBe("mau kopi atau teh");
    expect(h.state()).toBe("off");
  });

  test("paused before the verdict: only one mic stays open", async () => {
    const h = await later({ live: false });
    rest = "hang";
    await h.speak("mau kopi atau teh");
    while (h.state() !== "sending") await advance(CONV.TICK_MS);
    h.c.pause();
    await advance(JUDGE_MS + 1_000);
    expect(h.state()).toBe("paused");
    expect(fx.streams.filter((s) => !s.tracks[0]!.stopped)).toHaveLength(1);
    h.c.stop(null);
  });
});

describe("sending held words", () => {
  /** Holds one sentence and stays in the talk. */
  async function held(o: Parameters<typeof talk>[0] = {}) {
    const h = await later(o);
    rest = HOLD;
    await h.say("tolong kirim laporan ke Budi");
    expect(getHeld()?.text).toBe("tolong kirim laporan ke Budi");
    calls.length = 0;
    return h;
  }

  test.each(["Kirim.", "tolong kirim laporan ke Budi"])("%p sends them once, with one tone, and nothing is asked", async (again) => {
    const h = await held();
    await h.speak(again);
    await advance(CONV.END_SILENCE_MS + 500);
    expect(h.sent).toEqual(["tolong kirim laporan ke Budi"]);
    expect(getHeld()).toBeNull();
    expect(asked()).toEqual([]);
    expect(sentTones()).toBe(1);
    expect(h.state()).toBe("adding");
    expect(openMic()).not.toBeNull();
    h.c.stop(null);
  });

  test("the row of another chat is not sent by saying so", async () => {
    const h = await held();
    getHeld()!.managerId = "m2";
    await h.say("kirim");
    expect(h.sent).toEqual([]);
    h.c.stop(null);
  });

  test("Send pressed twice sends once, without a tone the open mic would hear; the talk waits for the reply", async () => {
    const h = await held();
    sendHeld(M);
    sendHeld(M);
    await advance(100);
    expect(h.sent).toEqual(["tolong kirim laporan ke Budi"]);
    expect(sentTones()).toBe(0);
    expect(h.state()).toBe("adding");
    h.c.stop(null);
  });

  test("Send after the talk was stopped, and after a new one began: the words go, no state changes", async () => {
    const h = await held();
    h.c.stop(null);
    const send = getHeld()!.send;
    const [states, notes] = [h.states.length, h.notes.length];
    sendHeld(M);
    await advance(100);
    expect(h.sent).toEqual(["tolong kirim laporan ke Budi"]);
    expect([h.states.length, h.notes.length, h.state()]).toEqual([states, notes, "off"]);
    h.c.start();
    await advance(500);
    send();
    await advance(100);
    expect(h.sent).toHaveLength(2);
    expect(h.state()).toBe("listening");
    h.c.stop(null);
  });

  test("a send that fails: today's note, the talk goes on", async () => {
    const h = await held({ send: async () => ({ failed: "Network down (no answer)." }) });
    sendHeld(M);
    await advance(100);
    expect(h.notes.at(-1)).toBe(`${SEND_FAILED} Network down (no answer).`);
    expect(h.state()).toBe("listening");
    h.c.stop(null);
  });

  test("the row is gone after 12 s: saying kirim sends nothing old", async () => {
    const h = await held();
    await advance(HELD_MS);
    expect(getHeld()).toBeNull();
    await h.say("kirim");
    expect(h.sent).toEqual([]);
    h.c.stop(null);
  });
});

describe("the sent tone", () => {
  test("sending does not wait for it, the mic does", async () => {
    const h = await later({ live: false });
    const sentAt = () => tones.at[tones.hz.indexOf(SENT_CUE.hz[0])]!;
    let at = 0, streams = 0;
    await h.speak("buka laporan kemarin");
    while (!h.sent.length) { streams = fx.streams.length; at = fx.now; await advance(10); }
    expect(sentAt()).toBeGreaterThanOrEqual(at);
    expect(h.state()).toBe("sending");
    expect(fx.streams).toHaveLength(streams);
    await advance(500);
    expect(fx.streams).toHaveLength(streams + 1);
    h.c.stop(null);
  });

  test("a fast order: the tone, then the mic", async () => {
    const h = await later();
    answers = [{ kind: "steps", mac: "Studio", did: ['app "Safari"'], more: false }];
    await h.speak("buka Safari");
    const streams = fx.streams.length;
    while (!sentTones()) await advance(10);
    expect(fx.streams).toHaveLength(streams);
    await advance(500);
    expect(fx.streams).toHaveLength(streams + 1);
    expect(h.state()).toBe("listening");
    h.c.stop(null);
  });

  test("an end word plays none", async () => {
    const h = await later();
    await h.say("selesai");
    expect(h.state()).toBe("off");
    expect(sentTones()).toBe(0);
  });
});

describe("a press", () => {
  const part = (text: string): VoiceEvent => ({ type: "voice", id: "r1", text, at: 1, managerId: M });
  /** Past the first press, with a reply playing. */
  async function replying(text = "laporan sudah selesai") {
    const h = await later();
    await h.say("buka laporan kemarin");
    deliver(part(text));
    await advance(100);
    expect(h.state()).toBe("speaking");
    rest = HOLD;
    return h;
  }

  test("he stops the reply himself: his next words are sent, marked", async () => {
    const h = await replying();
    expect(stopAllSpeech()).toBe(true);
    await advance(500);
    await h.say("mau kopi atau teh");
    expect(h.sent.at(-1)).toBe(`mau kopi atau teh\n\n${INTERRUPT_MARK}`);
    await h.say("mau kopi atau teh");
    expect(h.sent).toHaveLength(2);
    h.c.stop(null);
  });

  test("the host stops it: the next words are judged, and carry the mark when they are sent", async () => {
    const h = await replying();
    stopAllSpeech({ host: false });
    await advance(500);
    await h.say("mau kopi atau teh");
    expect(h.sent).toHaveLength(1);
    expect(getHeld()?.text).toBe("mau kopi atau teh");
    sendHeld(M);
    await advance(100);
    expect(h.sent.at(-1)).toBe(`mau kopi atau teh\n\n${INTERRUPT_MARK}`);
    h.c.stop(null);
  });

  test("Resume is a press, 'manager lanjut' is not", async () => {
    for (const byHand of [true, false]) {
      const h = await later();
      rest = HOLD;
      h.c.pause();
      await advance(500);
      if (byHand) h.c.resume();
      else { await h.speak("manager lanjut", 1_000); await advance(CONV.QUICK_SILENCE_MS + 500); }
      await advance(500);
      expect(h.state()).toBe("listening");
      await h.say("mau kopi atau teh");
      expect(h.sent).toEqual(byHand ? ["mau kopi atau teh"] : []);
      h.c.stop(null);
    }
  });

  test("Send now sends the turn unjudged", async () => {
    const h = await later();
    rest = HOLD;
    await h.speak("mau kopi atau teh");
    h.c.sendNow();
    await advance(500);
    expect(h.sent).toEqual(["mau kopi atau teh"]);
    h.c.stop(null);
  });

  describe("the manager's own voice after its reply", () => {
    /** The reply ends by itself, and speech is heard `after` ms later. */
    async function echo(said: string, after: number) {
      const h = await replying("Semua tes lulus dan laporan sudah saya kirim ke Budi");
      calls.length = 0;
      rest = PASS;
      fx.sources.at(-1)!.onended!();
      await advance(after);
      await h.say(said);
      return h;
    }

    test("four of its last words in order: held and never asked", async () => {
      const h = await echo("sudah saya kirim ke Budi", 700);
      expect(h.sent).toHaveLength(1);
      expect(getHeld()?.text).toBe("sudah saya kirim ke Budi");
      expect(asked()).toEqual([]);
      h.c.stop(null);
    });

    test.each([
      ["three of them", "kirim ke Budi sekarang", 700],
      ["another order", "Budi saya sudah kirim laporan", 700],
      ["too late to be an echo", "sudah saya kirim ke Budi", TAIL_MS + 500],
    ])("%s: judged like any words", async (_, said, after) => {
      const h = await echo(said, after);
      expect(h.sent.at(-1)).toBe(said);
      expect(getHeld()).toBeNull();
      h.c.stop(null);
    });
  });
});
