import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { INTERRUPT_MARK } from "../src/web/lib/conversation.bargein.ts";
import { SENT_CUE } from "../src/web/lib/conversation.cue.ts";
import { createConversation, PRESS_MS, SEND_FAILED, TAIL_MS } from "../src/web/lib/conversation.loop.ts";
import { JUDGE_MS } from "../src/web/lib/conversation.quick.ts";
import { CONV, type ConvState } from "../src/web/lib/conversation.vad.ts";
import { getHeld, HELD_LEFT_MS, HELD_MS, sendHeld, setHeld } from "../src/web/lib/held.client.ts";
import { LIVE_FALLBACK } from "../src/web/lib/live.fallback.ts";
import { resetLiveOptions } from "../src/web/lib/live.options.ts";
import { withNote } from "../src/web/lib/quick.client.ts";
import type { VoiceEvent } from "../src/web/lib/voice.browser.ts";
import { stopAllSpeech } from "../src/web/lib/voice.stop.ts";
import type { QuickCall, QuickOut } from "../src/voice/quick.types.ts";
import { advance, clip, deliver, devicesChange, fx, LOUD, M, openMic, QUIET, recordTones, useConversationFakes } from "./conversation.harness.ts";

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

  test("'Kirim.' sends them once, with one tone, and nothing is asked", async () => {
    const h = await held();
    await h.speak("Kirim.");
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

describe("once, and only when judged (T-2469)", () => {
  const LONG = "tolong cek laporan penjualan";
  /** Holds `text` and stays in the talk; the calls so far are forgotten. */
  async function row(text = LONG, o: Parameters<typeof talk>[0] = {}) {
    const h = await later(o);
    rest = HOLD;
    await h.say(text);
    expect(getHeld()?.text).toBe(text);
    calls.length = 0;
    return h;
  }
  const until = async (ok: () => boolean) => { for (let i = 0; i < 400 && !ok(); i++) await advance(CONV.TICK_MS); expect(ok()).toBe(true); };

  /** The turn ends and is written down as `text`, which no live words showed. */
  async function writtenAs(h: Awaited<ReturnType<typeof talk>>, text: string) {
    const gate = Promise.withResolvers<void>();
    fx.transcribeGate = gate.promise;
    await until(() => h.state() === "transcribing");
    fx.transcript = text;
    gate.resolve();
    await advance(500);
  }

  test("1: one word said again is judged again: held on hold, sent once on pass", async () => {
    const h = await row("halo");
    await h.say("halo");
    expect(asked()).toEqual(["halo"]);
    expect(h.sent).toEqual([]);
    expect(getHeld()?.text).toBe("halo");
    rest = PASS;
    await h.say("halo");
    expect(h.sent).toEqual(["halo"]);
    expect(getHeld()).toBeNull(); // else a tap would send it twice
    h.c.stop(null);
  });

  test.each([[LONG, LONG], [LONG, "Kirim."], ["halo", "halo"]])("2: %p held, Send tapped while he says %p: one message", async (text, again) => {
    const h = await row(text);
    rest = PASS;
    await h.speak(again);
    sendHeld(M);
    await advance(CONV.END_SILENCE_MS + JUDGE_MS + 500);
    expect(h.sent).toEqual([text]);
    expect(getHeld()).toBeNull();
    expect(openMic()).not.toBeNull();
    await h.say(text); // begun after it went out: new
    expect(h.sent).toEqual([text, text]);
    h.c.stop(null);
  });

  test.each([true, false])("the row said again and judged hold (live words: %p): nothing sent, one row, its 12 s start again", async (live) => {
    const h = await row("Makan di mana kita?", { live });
    const { at } = getHeld()!;
    await advance(6_000);
    await h.say("makan di mana kita");
    expect(asked()).toEqual(["makan di mana kita"]);
    expect(h.sent).toEqual([]);
    expect(sentTones()).toBe(0);
    expect(getHeld()?.text).toBe("makan di mana kita");
    const again = getHeld()!.at;
    expect(again).toBeGreaterThan(at + 6_000);
    await advance(again + HELD_MS - 100 - fx.now);
    expect(getHeld()).not.toBeNull();
    await advance(200);
    expect(getHeld()).toBeNull();
    h.c.stop(null);
  });

  test.each([PASS, { ...PASS, late: true }, 500] as Answer[])("the row said again and answered %p: sent once, the row gone", async (verdict) => {
    const h = await row();
    rest = verdict;
    await h.say(LONG);
    expect(asked()).toEqual([LONG]);
    expect(h.sent).toEqual([LONG]);
    expect(getHeld()).toBeNull();
    sendHeld(M);
    await advance(HELD_MS);
    expect(h.sent).toEqual([LONG]);
    h.c.stop(null);
  });

  test("the row said again with the manager's name in front: sent, whatever the verdict", async () => {
    for (const text of [LONG, "buka safari"]) {
      const h = await row(text, { name: "Amel" });
      await h.say(`Amel, ${text}`);
      expect(h.sent).toEqual([`Amel, ${text}`]);
      expect(getHeld()).toBeNull();
      h.c.stop(null);
    }
  });

  test.each(["Send is tapped", "the talk ends"])("the row said again waits for its first verdict and %s: one message, or the row stays", async (how) => {
    const h = await row(LONG, { live: false });
    rest = "hang";
    await h.speak(LONG);
    await until(() => h.state() === "sending");
    await advance(200);
    expect(asked()).toEqual([LONG]);
    const tap = how === "Send is tapped";
    if (tap) sendHeld(M); else h.c.stop(null);
    await advance(JUDGE_MS + 500);
    expect(h.sent).toEqual(tap ? [LONG] : []);
    expect(getHeld()?.text ?? null).toBe(tap ? null : LONG);
    h.c.stop(null);
  });

  test.each([true, false])("Send tapped while the row said again waits, and the answer is an order that fails (live words: %p): one message", async (live) => {
    const h = await row(LONG, { live });
    let answer!: (o: QuickOut) => void;
    answers = [new Promise<QuickOut>((r) => { answer = r; })];
    await h.speak(LONG);
    await until(() => asked().length > 0);
    sendHeld(M);
    answer({ kind: "steps", mac: "Studio", did: [], more: false, note: "It did not work." });
    await advance(3_000);
    expect(h.sent).toEqual([LONG]);
    expect(calls.map((c) => c.do)).toContain("untold"); // the dashboard tells the manager how it ended
    h.c.stop(null);
  });

  test("2: Send tapped while the repeat waits for its answer: one message", async () => {
    const h = await row();
    answers = ["hang"];
    await h.speak("tolong cek laporan");
    await advance(1_000);
    fx.transcript = LONG;
    await until(() => h.state() === "sending");
    sendHeld(M);
    await advance(5_000);
    expect(h.sent).toEqual([LONG]);
    h.c.stop(null);
  });

  test("3: 'kirim' begun before the row is over sends it, though the turn ends later", async () => {
    const h = await row();
    const { at } = getHeld()!;
    await advance(at + 9_500 - fx.now);
    await h.speak("kirim", 1_000);
    await until(() => h.sent.length > 0);
    expect(fx.now).toBeGreaterThan(at + HELD_MS);
    expect(h.sent).toEqual([LONG]);
    h.c.stop(null);
  });

  test.each(["silence", "error", "the talk ends", "pause", "other words held"])("4: he speaks and it ends in %p: the row still leaves by itself", async (how) => {
    const h = await row();
    const words = how === "other words held" ? "mau kopi atau teh" : "";
    if (how === "error") fx.transcribeFail = { error: "The service is down.", code: "failed" };
    await advance(getHeld()!.at + 9_000 - fx.now);
    await h.speak(words, 4_000);
    expect(getHeld()?.text).toBe(LONG); // past its 12 s: he is speaking
    if (how === "the talk ends") h.c.stop(null);
    if (how === "pause") h.c.pause();
    await until(() => !["hearing", "transcribing", "sending"].includes(h.state()!));
    await advance(HELD_LEFT_MS - 500);
    expect(getHeld()?.text).toBe(words || LONG);
    await advance(words ? HELD_MS : 600);
    expect(getHeld()).toBeNull();
    expect(h.sent).toEqual([]);
    h.c.stop(null);
  });

  test("5: the final words say more than the judged live ones: asked again, that verdict counts", async () => {
    const whole = "tolong buka laporan nanti kita makan dulu yuk";
    for (const [first, second, sent] of [[PASS, HOLD, false], [HOLD, PASS, true]] as const) {
      const h = await later();
      calls.length = 0;
      answers = [first, second];
      await h.speak("tolong buka laporan");
      await advance(1_000);
      await writtenAs(h, whole);
      expect(asked()).toEqual(["tolong buka laporan", whole]);
      expect(h.sent).toEqual(sent ? [whole] : []);
      expect(getHeld()?.text ?? null).toBe(sent ? null : whole);
      h.c.stop(null);
      setHeld(null);
    }
  });

  test.each(["Tolong, buka laporan penjualan kemarin.", "tolong buka laporan penjualan kemaren"])("6: the final text is %p: not asked again", async (final) => {
    const h = await later();
    await h.speak("tolong buka laporan penjualan kemarin");
    await advance(1_000);
    await writtenAs(h, final);
    expect(asked()).toEqual(["tolong buka laporan penjualan kemarin"]);
    expect(h.sent).toEqual([final]);
    h.c.stop(null);
  });

  test.each(["while he is silent", "after the turn ended"])("7: the repeat's open question becomes steps %s: done, nothing sent, the row gone", async (when) => {
    const h = await row();
    let answer!: (o: QuickOut) => void;
    answers = [new Promise<QuickOut>((r) => { answer = r; })];
    await h.speak("tolong cek laporan");
    await advance(1_000);
    fx.transcript = LONG;
    if (when === "after the turn ended") { await until(() => h.state() === "sending"); await advance(200); }
    expect(h.sent).toEqual([]);
    answer({ kind: "steps", mac: "Studio", did: ['app "Safari"'], more: false });
    await advance(2_000);
    expect(h.sent).toEqual([]);
    expect(getHeld()).toBeNull();
    expect(asked()).toHaveLength(1);
    h.c.stop(null);
  });

  test("7: the repeat's open question is answered pass: the row is sent once", async () => {
    const h = await row();
    rest = PASS;
    let answer!: (o: QuickOut) => void;
    answers = [new Promise<QuickOut>((r) => { answer = r; })];
    await h.speak("tolong cek laporan");
    await advance(1_000);
    fx.transcript = LONG;
    await until(() => h.state() === "sending");
    answer(PASS);
    await advance(1_000);
    expect(h.sent).toEqual([LONG]);
    expect(sentTones()).toBe(1);
    h.c.stop(null);
  });

  test("7: the repeat's open question gets a spoken answer: his words go once, with its note", async () => {
    const h = await row();
    answers = [{ kind: "say", mac: "Studio", line: "Sedang dicek.", note: "Already said." }];
    await h.speak("tolong cek laporan");
    fx.transcript = LONG;
    await advance(3_000);
    expect(h.sent).toEqual([`${LONG}\n\n[By voice: Already said.]`]);
    expect(getHeld()).toBeNull();
    h.c.stop(null);
  });

  test("the talk ends while the repeat, or 'kirim', waits for an answer: the row stays as it was, then leaves", async () => {
    for (const again of [LONG, "kirim"]) {
      const h = await row();
      answers = ["hang"];
      await h.speak("tolong cek laporan");
      await advance(1_000);
      await writtenAs(h, again);
      expect(h.state()).toBe("sending");
      h.c.stop(null);
      await advance(3_000);
      expect(getHeld()?.text).toBe(LONG);
      await advance(HELD_LEFT_MS);
      expect(getHeld()).toBeNull();
      expect(h.sent).toEqual([]);
      fx.transcribeGate = null;
    }
  });

  const BUDI = "kirim laporan ke Budi";

  test.each([
    [BUDI, `Jangan ${BUDI}.`],
    ["kirim laporan bulanan ke Budi", "kirim laporan bulanan ke Andi"],
    [BUDI, "Kirim laporan ke Budi."],
    ["jalankan testnya", "jangan jalankan testnya"],
  ])("corrected: %p held, he says %p, judged pass: only the words he says now, once", async (text, now) => {
    const h = await row(text);
    rest = PASS;
    await h.say(now);
    expect(h.sent).toEqual([now]);
    expect(getHeld()).toBeNull();
    expect(asked()).toEqual([now]);
    expect(sentTones()).toBe(1);
    expect(h.state()).toBe("adding");
    sendHeld(M);
    await advance(HELD_MS);
    expect(h.sent).toEqual([now]);
    h.c.stop(null);
  });

  test.each([PASS, HOLD, { ...PASS, busy: true, note: "An earlier order still runs." }] as QuickOut[])("corrected while a question is open, answered %p: only the new words, sent or in the row", async (out) => {
    const h = await row(BUDI);
    rest = out;
    let answer!: (o: QuickOut) => void;
    answers = [new Promise<QuickOut>((r) => { answer = r; })];
    await h.speak("jangan kirim");
    await advance(1_000);
    fx.transcript = `jangan ${BUDI}`;
    await until(() => h.state() === "sending");
    answer(out);
    await advance(1_000);
    const goes = out === PASS;
    expect(h.sent).toEqual(goes ? [`jangan ${BUDI}`] : []);
    expect(getHeld()?.text ?? null).toBe(goes ? null : `jangan ${BUDI}`);
    h.c.stop(null);
  });

  test.each([
    [`${BUDI} besok`, PASS], [`${BUDI} besok`, HOLD], [`jangan ${BUDI}`, PASS], [`jangan ${BUDI}`, HOLD], [`${BUDI}.`, PASS], ["kirim", PASS],
  ])("corrected: Send tapped while he says %p, judged %p: dropped only when it adds nothing", async (now, verdict) => {
    const h = await row(BUDI);
    rest = verdict;
    await h.speak(now);
    sendHeld(M);
    await advance(CONV.END_SILENCE_MS + JUDGE_MS + 500);
    const adds = /besok|jangan/.test(now);
    expect(h.sent).toEqual(adds && verdict === PASS ? [BUDI, now] : [BUDI]);
    expect(getHeld()?.text ?? null).toBe(adds && verdict === HOLD ? now : null);
    h.c.stop(null);
  });

  test("corrected: Send tapped while the correction waits for an answer: both go, once each", async () => {
    const h = await row(BUDI);
    answers = ["hang"];
    await h.speak("jangan kirim");
    await advance(1_000);
    fx.transcript = `jangan ${BUDI}`;
    await until(() => h.state() === "sending");
    sendHeld(M);
    await advance(5_000);
    expect(h.sent).toEqual([BUDI, `jangan ${BUDI}`]);
    expect(getHeld()).toBeNull();
    h.c.stop(null);
  });

  test.each([[`jangan ${BUDI}`, `jangan ${BUDI}`], ["Kirim laporan ke Budi.", BUDI], ["kirim", BUDI]])("corrected: the talk ends while %p waits: the row says %p", async (now, shown) => {
    const h = await row(BUDI);
    answers = ["hang"];
    await h.speak("jangan dulu");
    await advance(1_000);
    await writtenAs(h, now);
    expect(h.state()).toBe("sending");
    h.c.stop(null);
    await advance(3_000);
    expect(getHeld()?.text).toBe(shown);
    expect(h.sent).toEqual([]);
    h.c.stop(null);
  });

  test.each(["hang", 500, { ...PASS, busy: true }, { ...PASS, late: true }] as Answer[])("the live words judged, the final ones differ and that question ends with %p: hold stays, pass does not", async (second) => {
    const busy = typeof second === "object" && "busy" in second;
    for (const first of [HOLD, PASS]) {
      const h = await later();
      answers = [first, second];
      await h.speak("mau kopi");
      await advance(1_000);
      await writtenAs(h, "mau kopi atau teh");
      await advance(JUDGE_MS);
      expect(asked().slice(-2)).toEqual(["mau kopi", "mau kopi atau teh"]);
      const stays = first === HOLD || busy;
      expect(h.sent).toEqual(stays ? [] : ["mau kopi atau teh"]);
      expect(getHeld()?.text ?? null).toBe(stays ? "mau kopi atau teh" : null);
      h.c.stop(null);
      setHeld(null);
      fx.transcribeGate = null;
    }
  });

  test("8: another order stood in the way: held, with the manager's name sent", async () => {
    for (const text of ["mau kopi atau teh", "Amel, buka laporan"]) {
      const named = text.startsWith("Amel");
      const h = await later({ name: "Amel" });
      rest = { ...PASS, busy: true, note: "An earlier order still runs." };
      await h.say(text);
      expect(h.sent).toHaveLength(named ? 1 : 0);
      if (!named) expect(getHeld()?.text).toBe(text);
      h.c.stop(null);
    }
  });

  test("8: his own order still runs and no verdict comes in time: held", async () => {
    const h = await later({ live: false });
    answers = [{ kind: "steps", mac: "Studio", line: 'app "Safari"', did: [], more: true }];
    rest = "hang";
    await h.say("buka Safari");
    await h.say("mau kopi atau teh");
    await advance(JUDGE_MS);
    expect(h.sent).toEqual([]);
    expect(getHeld()?.text).toBe("mau kopi atau teh");
    h.c.stop(null);
  });

  test("10: Send after the talk ended: a notice when it fails, none when it works", async () => {
    for (const fails of [true, false]) {
      const h = await row(LONG, { send: async () => (fails ? { failed: "Network down (no answer)." } : true) });
      h.c.stop(null);
      const before = h.notes.length;
      sendHeld(M);
      await advance(100);
      expect(h.notes.slice(before)).toEqual(fails ? [`${SEND_FAILED} Network down (no answer).`] : []);
      expect(h.state()).toBe("off");
    }
  });
});

describe("the microphone opens though his words go out meanwhile", () => {
  const LONG = "tolong cek laporan penjualan";
  const openMics = () => fx.streams.filter((s) => !s.tracks[0]!.stopped).length;
  /** No microphone is granted until the returned function runs. */
  function holdMic(): () => void {
    const media = navigator.mediaDevices, real = media.getUserMedia;
    const { promise, resolve } = Promise.withResolvers<void>();
    media.getUserMedia = async (o) => { await promise; return real.call(media, o); };
    return resolve;
  }

  test.each(["its tone", "the microphone"])("Send tapped while his turn waits for %s", async (what) => {
    const h = await later();
    rest = HOLD;
    await h.say(LONG);
    deliver(clip("c1", M));
    await advance(100);
    expect(h.state()).toBe("speaking");
    const n = fx.streams.length;
    const grant = what === "its tone" ? () => {} : holdMic();
    stopAllSpeech(); // the tone, then the microphone
    if (what !== "its tone") await advance(500);
    expect(fx.streams).toHaveLength(n);
    sendHeld(M);
    await advance(0);
    expect(h.state()).toBe("adding");
    expect(fx.streams).toHaveLength(n);
    grant();
    await advance(500);
    expect(h.sent).toHaveLength(1);
    expect(fx.streams).toHaveLength(n + 1);
    expect(openMics()).toBe(1);
    expect(h.state()).toBe("adding");
    h.c.stop(null);
  });

  test("an order that fails sends his words while the microphone is asked for", async () => {
    const h = await later();
    answers = [{ kind: "steps", mac: "Studio", did: [], more: false, note: "It did not work." }];
    await h.speak("buka Safari");
    const grant = holdMic();
    devicesChange(); // so the next turn asks for a new one
    const written = Promise.withResolvers<void>();
    fx.transcribeGate = written.promise;
    await advance(3_000);
    expect(h.state()).toBe("listening");
    expect(h.sent).toEqual([]);
    written.resolve();
    await advance(100);
    expect(h.sent).toHaveLength(1);
    expect(h.state()).toBe("adding");
    expect(openMics()).toBe(0);
    grant();
    await advance(100);
    expect(openMics()).toBe(1);
    expect(h.state()).toBe("adding");
    h.c.stop(null);
  });

  test("the talk ended, or its next reply began, before the microphone was granted: it does not open", async () => {
    for (const how of ["ended", "reply"]) {
      const h = await later({ live: false });
      rest = "hang";
      await h.speak("mau kopi atau teh");
      while (h.state() !== "sending") await advance(CONV.TICK_MS);
      const grant = holdMic();
      h.c.pause(); // its microphone waits for "manager lanjut"
      if (how === "ended") h.c.stop(null);
      else deliver(clip("c1", M));
      await advance(JUDGE_MS + 1_000);
      expect(h.state()).toBe(how === "ended" ? "off" : "speaking");
      grant();
      await advance(100);
      expect(openMics()).toBe(0);
      h.c.stop(null);
    }
  });
});

describe("the sent tone", () => {
  test("sending does not wait for it, the next recording does", async () => {
    const h = await later({ live: false });
    const sentAt = () => tones.at[tones.hz.indexOf(SENT_CUE.hz[0])]!;
    let at = 0, recs = 0;
    await h.speak("buka laporan kemarin");
    while (!h.sent.length) { recs = fx.recs.length; at = fx.now; await advance(10); }
    expect(sentAt()).toBeGreaterThanOrEqual(at);
    expect(h.state()).toBe("sending");
    expect(fx.recs).toHaveLength(recs);
    await advance(500);
    expect(fx.recs).toHaveLength(recs + 1);
    h.c.stop(null);
  });

  test("a fast order: the tone, then the next recording", async () => {
    const h = await later();
    answers = [{ kind: "steps", mac: "Studio", did: ['app "Safari"'], more: false }];
    await h.speak("buka Safari");
    const recs = fx.recs.length;
    while (!sentTones()) await advance(10);
    expect(fx.recs).toHaveLength(recs);
    await advance(500);
    expect(fx.recs).toHaveLength(recs + 1);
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
