// The pure parts of scripts/voice.talk.check.ts: when a sound is laid, when a turn begins, and what a case's events say.
import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CASES, casesOf, lay, overFrom, overReply, sceneOf, type Case, type Step } from "../scripts/voice.talk/cases.ts";
import { askedWords, kindOf, promptsOf, QUICK_BEGIN, quickAnswer, readLog, shimText } from "../scripts/voice.talk/claude.ts";
import { publicEnv } from "../scripts/voice.talk/home.ts";
import { alike, heardSounds, judge, lastIsWhole, micUse, ownWords, REPLY, replyAt, replyCell, seconds, turnsOf, type PageEvent, type Played } from "../scripts/voice.talk/judge.ts";
import { placeOf, reads, speechEvent, turnTeller } from "../scripts/voice.talk/page.ts";
import { gainOf, isSpeech, level, RATE, readWav, recordings, room, shape, wavOf } from "../scripts/voice.talk/sounds.ts";
import { toneResult } from "../scripts/voice.talk/tones.ts";
import { QUICK_SYSTEM } from "../src/voice/quick.words.ts";

const rms = (x: Float32Array) => Math.sqrt(x.reduce((s, y) => s + y * y, 0) / x.length);
const tone = (seconds: number, amp = 0.5) => Float32Array.from({ length: seconds * RATE }, (_, i) => amp * Math.sin(i / 10));

/** The clips of a reply: the last two sentences are one clip. */
const TEXTS = [REPLY[0], REPLY[1], `${REPLY[2]} ${REPLY[3]}`], SECONDS = [3, 4, 5];
/** Clip `clip` of a reply begins at `t`, `from` seconds into it. */
const clip = (t: number, clip: number, from = 0): PageEvent => ({ t, ev: "clip", clip, from, seconds: SECONDS[(clip - 1) % 3]!, text: TEXTS[(clip - 1) % 3]! });
const stop = (t: number, clip: number): PageEvent => ({ t, ev: "clipOver", clip });
/** A reply of three clips from 1000 on, spoken to its end at 13000. */
const REPLY_EVENTS: PageEvent[] = [clip(1000, 1), stop(4000, 1), clip(4010, 2), stop(8010, 2), clip(8020, 3), stop(13_020, 3), stop(13_021, 3)];
const order = CASES[0]!.expect.sent[0]!;
const played = (over: Partial<Played>): Played => ({ name: "order", from: 0, to: 500, text: order, over: false, heard: true, ...over });

describe("sounds", () => {
  test("a WAV comes back as it was written, and stereo at another rate as mono at 48 kHz", () => {
    expect(rms(readWav(wavOf(tone(1))))).toBeCloseTo(rms(tone(1)), 3);
    const stereo = wavOf(tone(1));
    const v = new DataView(stereo.buffer);
    v.setUint16(22, 2, true);
    v.setUint32(24, RATE / 2, true);
    expect(readWav(stereo).length).toBe(RATE);
    expect(() => readWav(new Uint8Array(50))).toThrow("not a WAV file");
  });

  test("every sound gets the same level, and the silence around it is cut", () => {
    const quiet = new Float32Array(3 * RATE);
    quiet.set(tone(1, 0.01), RATE);
    const x = level(quiet);
    expect(x.length).toBe(RATE);
    expect(20 * Math.log10(rms(x))).toBeCloseTo(-20, 0);
    expect(() => level(new Float32Array(RATE))).toThrow("silent");
  });

  test("the room is never silent, far below a voice, and the same at every run", () => {
    const x = room(2);
    expect(x.length).toBe(2 * RATE);
    expect(20 * Math.log10(rms(x))).toBeCloseTo(-58, 0);
    expect(room(2)).toEqual(x);
  });
});

describe("when a turn begins, and whether it is over a reply", () => {
  /** A page and its clock: `at` is told what happens when. */
  const page = (make = turnTeller) => {
    let time = 0;
    const waits: { at: number; work(): void }[] = [], told: { t: number; ev: "mic"; id: number; over: boolean }[] = [];
    const turns = make((e) => told.push(e), () => time, (work, ms) => waits.push({ at: time + ms, work }));
    const until = (t: number) => {
      for (const w of waits.filter((w) => w.at <= t)) { time = w.at; waits.splice(waits.indexOf(w), 1); w.work(); }
      time = t;
    };
    return { turns, at: (t: number, work: () => void) => { until(t); work(); }, end: () => { until(time + 1000); return told.map((e) => [e.t, e.over]); } };
  };
  /** An order, a reply of two clips with a turn over it, and a turn after it; `streamOf` gives the stream of each turn. */
  const conversation = async (streamOf: (turn: number) => object, make = turnTeller) => {
    const { turns, at, end } = page(make);
    const steps: [number, () => void][] = [
      [1000, () => turns.recorderStarts(streamOf(1))],
      [4000, () => { turns.recorderStops(streamOf(1)); turns.posted(); }],
      [5000, () => turns.clipAsked("a")],
      [5400, () => turns.clipBegins(1, "a", 3000)],
      [5700, () => turns.recorderStarts(streamOf(2))],
      [6000, () => turns.clipAsked("b")],
      [8400, () => turns.clipEnds(1)],
      [8450, () => turns.clipBegins(2, "b", 2000)],
      [10_450, () => { turns.clipEnds(2); turns.recorderStops(streamOf(2)); }],
      [11_000, () => turns.recorderStarts(streamOf(3))],
    ];
    for (const [t, work] of steps) {
      at(t, work);
      await Promise.resolve(); // each one is a task of its own in the page
    }
    return end();
  };
  const TURNS = [[1000, false], [5700, true], [11_000, false]];

  test("a page with a microphone per turn and one that keeps it are told alike", async () => {
    const kept = {}, own = [{}, {}, {}, {}];
    expect(await conversation((n) => own[n]!)).toEqual(TURNS);
    expect(await conversation(() => kept)).toEqual(TURNS);
  });
  test("a recorder that is stopped and started in one go goes on with its turn; later it is a new one", async () => {
    const { turns, at, end } = page(), s = {};
    at(0, () => turns.recorderStarts(s));
    at(3000, () => { turns.recorderStops(s); turns.recorderStarts(s); });
    at(6000, () => turns.recorderStops(s));
    await Promise.resolve();
    at(6000, () => turns.recorderStarts(s));
    expect(end()).toEqual([[0, false], [6000, false]]);
  });
  test("dictation is no turn", () => {
    const { turns, at, end } = page(), s = {};
    turns.dictates(s);
    at(0, () => turns.recorderStarts(s));
    expect(end()).toEqual([]);
  });
  test("the reply may begin just after the recorder, or be on its way", () => {
    const soon = page();
    soon.at(0, () => soon.turns.recorderStarts({}));
    soon.at(100, () => soon.turns.clipBegins(1, "a", 3000));
    expect(soon.end()).toEqual([[0, true]]);
    const due = page();
    due.at(0, () => due.turns.clipAsked("a"));
    due.at(10, () => due.turns.recorderStarts({}));
    due.at(2000, () => due.turns.clipBegins(1, "a", 3000));
    expect(due.end()).toEqual([[10, true]]);
  });
  test("a clip that was fetched ahead and never sounds makes no turn one over the reply", () => {
    const after = (last: (t: ReturnType<typeof turnTeller>) => void) => {
      const { turns, at, end } = page();
      at(0, () => turns.clipBegins(1, "a", 3000));
      at(100, () => turns.clipAsked("b"));
      at(1000, () => last(turns));
      at(2000, () => turns.recorderStarts({}));
      return end();
    };
    expect(after((t) => t.clipEnds(1))).toEqual([[2000, false]]); // cut short
    expect(after((t) => { t.posted(); t.clipEnds(1); })).toEqual([[2000, false]]);
    const whole = page();
    whole.at(0, () => whole.turns.clipAsked("a"));
    whole.at(10, () => whole.turns.clipLost("a"));
    whole.at(20, () => whole.turns.recorderStarts({}));
    expect(whole.end()).toEqual([[20, false]]);
  });
  test("the level is read from the microphone, also behind nodes that change the sound, never from the reply", () => {
    const [mic, compressor, analyser, reply, other] = [{}, {}, {}, {}, {}];
    const inputs = new Map<object, Set<object>>([[analyser!, new Set([compressor!])], [compressor!, new Set([mic!, analyser!])], [other!, new Set([reply!])]]);
    expect([mic, analyser, other].map((n) => reads(n!, new Set([mic!]), inputs))).toEqual([true, true, false]);
  });
  test("what is given to the page as text needs nothing of its file", async () => {
    const alone = <T,>(f: T) => new Function(`return (${String(f)})`)() as T;
    expect(await conversation(() => TURNS, alone(turnTeller))).toEqual(TURNS);
    const mic = {};
    expect(alone(reads)(mic, new Set([mic]), new Map())).toBe(true);
  });
  test("a sound over the reply counts from when both the turn and the reply had begun", () => {
    expect(overFrom(5700, 5400)).toBe(5730);
    expect(overFrom(9000, 5400)).toBe(9000);
  });
  test("a run tells how many microphones were opened and the loudest level the page heard", () => {
    const events: PageEvent[] = [{ t: 0, ev: "open", id: 1 }, { t: 100, ev: "level", rms: 0.08 }, { t: 900, ev: "open", id: 2 }, { t: 9000, ev: "level", rms: 0.001 }];
    expect(micUse(events, [played({})])).toEqual({ opened: 2, loudest: 0.08 });
    expect(micUse(events.slice(0, 1), [played({})])).toEqual({ opened: 1, loudest: null });
  });
});

describe("where a button is pressed", () => {
  const at = (x: number, free = true) => ({ x, y: 823, name: "", free });
  /** What each look finds; the last one stays. */
  const press = (...looks: (ReturnType<typeof at> | null)[]) => placeOf("b", async () => (looks.length > 1 ? looks.shift()! : looks[0]!), async () => undefined);
  test("at its last place, when its neighbour is drawn late and moves it", async () => {
    expect((await press(at(1045), at(867), at(835), at(835))).x).toBe(835);
  });
  test("only when nothing lies over it any more", async () => {
    expect(await press(at(835, false), at(835, false), at(835))).toEqual(at(835));
  });
  test("not at all when it is gone, stays covered or never stands still", async () => {
    await expect(press(null)).rejects.toThrow("there is no b to press");
    await expect(press(at(1), null)).rejects.toThrow("there is no b to press");
    await expect(press(at(1, false))).rejects.toThrow("something lies over b");
    await expect(press(...Array.from({ length: 100 }, (_, i) => at(i)))).rejects.toThrow("b does not stand still");
  });
});

describe("when a sound begins", () => {
  const steps = CASES.find((c) => c.id === "4")!.steps;
  const from = (m: Parameters<typeof lay>[1]) => lay(steps, m, () => 1000).map((s) => s.from);
  test("a step waits for its moment, and so does everything after it", () => {
    expect(from({ mics: [] })).toEqual([]);
    expect(from({ listen: 0, mics: [0] })).toEqual([500]);
    expect(from({ listen: 0, replied: 20_000, mics: [0, 20_000] })).toEqual([500, 21_500, 22_900]);
    expect(from({ listen: 0, replied: 20_000, mics: [0, 20_000, 30_000] })).toEqual([500, 21_500, 22_900, 30_500]);
  });
});

describe("what happened to a reply", () => {
  test("it went on", () => expect(replyAt(REPLY_EVENTS, 3000)).toEqual({ how: "went on", pausedMs: 0, longestMs: 0, quietMs: null, slow: null }));
  test("none played", () => expect(replyAt(REPLY_EVENTS, 20_000).how).toBe("none"));
  test("it was broken off in the middle of a clip", () => {
    expect(replyAt([...REPLY_EVENTS.slice(0, 3), stop(5000, 2)], 4500)).toEqual({ how: "broken off", pausedMs: 0, longestMs: 0, quietMs: 500, slow: null });
  });
  test("it was broken off between two sentences", () => expect(replyAt(REPLY_EVENTS.slice(0, 2), 3500).how).toBe("broken off"));
  test("it paused and went on where it was", () => {
    const paused = [...REPLY_EVENTS.slice(0, 3), stop(5010, 2), clip(8010, 2, 1), stop(11_010, 2), clip(11_020, 3), stop(16_020, 3)];
    expect(replyAt(paused, 4800)).toEqual({ how: "paused", pausedMs: 3000, longestMs: 3000, quietMs: 210, slow: null });
  });
  test("it is over when every sentence was spoken, not in a silence before the last ones", () => {
    expect([4, 5, 6].map((n) => lastIsWhole(REPLY_EVENTS.slice(0, n)))).toEqual([false, false, true]);
    expect(lastIsWhole([...REPLY_EVENTS, { t: 14_000, ev: "post", text: "lagi" }])).toBe(false);
  });
  test("a part that was left out is no whole reply", () =>
    expect(lastIsWhole([...REPLY_EVENTS.slice(0, 3), stop(5010, 2), clip(8010, 2, 3), stop(9010, 2), clip(9020, 3), stop(14_020, 3)])).toBe(false));
});

describe("the verdict", () => {
  const verdict = (o: { sent?: string[]; events?: PageEvent[]; played?: Played[]; log?: boolean; expect?: Parameters<typeof judge>[0] }) =>
    judge(o.expect ?? { sent: [order] }, o.events ?? REPLY_EVENTS, o.played ?? [played({})], (o.sent ?? [order]).map((text) => ({ at: 0, text })), o.log ?? true);

  test("sent once and answered passes, with the wait for the answer", () => {
    const o = verdict({});
    expect(o.why).toEqual([]);
    expect(o.answerMs).toBe(500);
  });
  test("sent twice, something else sent, or nothing sent fails", () => {
    expect(verdict({ sent: [order, order] }).result).toBe("FAIL");
    expect(verdict({ sent: [order, "Terima kasih."] }).why).toEqual(['sent, and must not be: "Terima kasih."']);
    expect(verdict({ sent: [] }).why).toEqual([`not sent: "${order}"`]);
  });
  test("the wrong order fails", () => expect(verdict({ expect: { sent: ["satu dua tiga", order] }, sent: [order, "satu dua tiga"] }).result).toBe("FAIL"));
  test("nothing heard, or a log that did not run, proves nothing", () => {
    expect(verdict({ played: [played({ heard: false })] }).why).toEqual(['the page did not hear "order"']);
    expect(verdict({ log: false }).result).toBe("FAIL");
  });
  test("a long silence between two sentences makes it slow, and hides no other fault", () => {
    const late = [clip(0, 1), stop(2800, 1), clip(7400, 2), stop(11_400, 2), clip(11_410, 3), stop(16_410, 3)];
    expect(verdict({ events: late })).toMatchObject({ result: "SLOW", why: [], slow: { ms: 4600, until: 7400 }, reply: { how: "went on" } });
    expect(verdict({ events: late, sent: [order, "Halo."] })).toMatchObject({ result: "FAIL", slow: { ms: 4600 } });
    expect(verdict({ events: late.slice(0, 4) })).toMatchObject({ result: "FAIL", why: ["the first reply was broken off, with nothing sounding over it"], slow: null });
    const shortened = late.map((e): PageEvent => (e.ev === "clip" && e.clip === 3 ? { ...e, text: REPLY[2] } : e));
    expect(verdict({ events: shortened })).toMatchObject({ result: "FAIL", slow: null });
    // A sound in that silence made it: a pause.
    const under = verdict({ events: late, played: [played({}), played({ name: "tone", text: null, from: 2500, to: 5000, over: true })] });
    expect(under).toMatchObject({ result: "FAIL", slow: null, reply: { how: "paused", pausedMs: 4600 } });
  });
  test("a missing held line and a first reply that broke off by itself fail", () => {
    expect(verdict({ expect: { sent: [order], held: ["makan siang di mana"] } }).result).toBe("FAIL");
    expect(verdict({ events: REPLY_EVENTS.slice(0, 2) }).why).toEqual(["the first reply was broken off, with nothing sounding over it"]);
    expect(verdict({ expect: { sent: [order], endsSent: true }, events: [] }).why).toEqual([]);
  });
  test("held words must stand in the place asked for, in one place, with Kirim", () => {
    const why = (places: ("row" | "balloon" | "notice")[], send = true) => verdict({ expect: { sent: [order], held: ["makan siang di mana"], place: "balloon" }, events: [...REPLY_EVENTS, { t: 20_000, ev: "held", text: "Makan siang di mana?", places, send }] }).why;
    expect(why(["balloon"])).toEqual([]);
    expect(why(["row"])).toEqual(["the held words stood in the row, not in the balloon"]);
    expect(why(["balloon"], false)).toEqual(["the held words had no Kirim"]);
    expect(why(["balloon", "notice"])).toEqual(["the held words stood in two places at once"]);
  });
  test('"kirim" does not pass for "jangan kirim"', () => {
    const no = "Jangan kirim laporan ke Budi", yes = "Kirim laporan ke Budi";
    const said = [played({ text: no }), played({ text: yes })];
    expect(verdict({ expect: { sent: [no] }, played: said, sent: [yes] }).result).toBe("FAIL");
    expect(verdict({ expect: { sent: [no] }, played: said, sent: [no] }).result).toBe("PASS");
  });
  test("each turn tells what was heard, asked, answered and sent", () => {
    const turns = turnsOf([{ t: 1, ev: "mic", id: 1, over: false }, { t: 2, ev: "words", by: "live", text: "hal", error: null }, { t: 3, ev: "words", by: "final", text: "halo", error: null }, { t: 9, ev: "mic", id: 2, over: false }, { t: 12, ev: "post", text: "halo" }], [{ at: 5, asked: "halo", answer: "PASS" }]);
    expect(turns).toEqual([{ from: 1, live: ["hal"], final: "halo", asked: [{ text: "halo", answer: "PASS" }], sent: [], held: [] }, { from: 9, live: [], final: null, asked: [], sent: ["halo"], held: [] }]);
  });
  test("a tone's result: its words, its recording, and what the detector took for speech until the message went out", () => {
    const events: PageEvent[] = [{ t: 0, ev: "voice", p: 0.4 }, { t: 32, ev: "voice", p: 0.6 }, { t: 64, ev: "voice", p: 0.4 }, { t: 96, ev: "voice", p: 0.1 }, { t: 100, ev: "words", by: "live", text: "Terima kasih.", error: null }, { t: 200, ev: "clipMade", ms: 4000 }, { t: 300, ev: "post", text: "Terima kasih." }, { t: 400, ev: "voice", p: 0.9 }];
    expect(toneResult(events, [])).toEqual({ live: ["Terima kasih."], final: [], sent: [], clipMs: 4000, speechMs: 64, spanMs: 64, topProb: 0.6 });
  });
  test("words are heard as words, a tone and a word over a reply by their level", () => {
    const loud: PageEvent[] = [{ t: 100, ev: "level", rms: 0.1 }];
    const heard = (events: PageEvent[], over: Partial<Played>) => heardSounds(events, [played(over)])[0]!.heard;
    expect(heard(loud, {})).toBe(false);
    expect(heard([{ t: 900, ev: "words", by: "live", text: "cek pengujian yang gagal", error: null }], {})).toBe(true);
    expect(heard(loud, { text: null })).toBe(true);
    expect(heard([{ t: 100, ev: "level", rms: 0.001 }], { text: null })).toBe(false);
    expect(heard(loud, { over: true })).toBe(true);
  });
  test("speech recognition may write a word differently; the app's own lines are no words of his", () => {
    expect(alike(order, "Cek pengujian yang gagal tadi lalu perbaikan.")).toBeGreaterThan(0.6);
    expect(alike(order, "Di warung depan aja yuk")).toBe(0);
    expect(ownWords("Halo.\n\n[Owner interrupted your spoken reply]\n\n[msg d996f5]")).toBe("Halo.");
    expect(ownWords("[claude-manager] An order is not filed yet.\n\nHalo.\n\n[msg d996f5]")).toBe("Halo.");
  });
});

describe("sounds and presses over a reply: the right thing passes, a wrong one fails", () => {
  const posted: PageEvent = { t: 600, ev: "post", text: order };
  const whole: PageEvent[] = [posted, { t: 1000, ev: "subtitle", text: REPLY[0] }, ...REPLY_EVENTS, { t: 13_500, ev: "subtitle", text: null }];
  /** The reply stops in its second sentence. */
  const cut = (t: number): PageEvent[] => [...whole.slice(0, 5), stop(t, 2), { t: t + 100, ev: "subtitle", text: null }];
  const row = (text: string): PageEvent => ({ t: 14_000, ev: "held", text, places: ["row"], send: true });
  const why = (id: string, over: Partial<Played>[], events: PageEvent[], more: string[] = []) => {
    const it = CASES.find((c) => c.id === id)!;
    const sounds = [played({}), ...over.map((p, i) => played({ name: it.steps[i + 1]!.name, over: true, ...p }))];
    const o = judge(it.expect, events, sounds, [order, ...more].map((text) => ({ at: 0, text })), true);
    expect(o.result).toBe(o.why.length ? "FAIL" : "PASS");
    return o.why;
  };

  test("10b: jangan stops the reply and stands in the held line", () => {
    const no = [{ from: 4500, to: 5000, text: "Jangan." }];
    expect(why("10b", no, [...cut(5400), row("Jangan.")])).toEqual([]);
    expect(why("10b", no, cut(5400))).toEqual(["not shown: Jangan"]);
    expect(why("10b", no, [...whole, row("Jangan.")])).toEqual(["the reply went on"]);
    expect(why("10b", no, [...cut(5400), row("Jangan.")], ["Jangan."])).toEqual(['sent, and must not be: "Jangan."']);
  });
  test("10c: a short word stands in the held line and the reply goes on", () => {
    const word = [{ from: 4500, to: 5000, text: "Oke." }];
    expect(why("10c", word, [...whole, row("Oke.")])).toEqual([]);
    expect(why("10c", word, whole)).toEqual(["not shown: Oke"]);
    expect(why("10c", word, [...cut(5400), row("Oke.")])).toEqual(["the reply was broken off"]);
    expect(why("10c", word, [...whole, row("Oke.")], ["Oke."])).toEqual(['sent, and must not be: "Oke."']);
  });
  test("10d: silent from Jeda to Lanjutkan, then on from where it was", () => {
    const friend = [{ from: 8000, to: 10_000, text: "Di warung depan aja yuk" }];
    const press = (t: number, what: "pause" | "go on"): PageEvent => ({ t, ev: "press", what });
    const paused = [...whole.slice(0, 5), press(6500, "pause"), stop(6600, 2)];
    const rest = (from: number) => [press(13_000, "go on"), clip(13_050, 2, from), stop(13_050 + (4 - from) * 1000, 2), clip(18_000, 3), stop(23_000, 3)];
    expect(why("10d", friend, [...paused, ...rest(2.59)])).toEqual([]);
    expect(why("10d", friend, [...paused, clip(9000, 2, 2.59), stop(9500, 2), ...rest(2.59)])).toEqual(["the reply was heard while it was paused"]);
    expect(why("10d", friend, [...paused, ...rest(0)])).toEqual(["the reply did not go on from where it was"]);
    expect(why("10d", friend, [...paused, press(13_000, "go on")])).toEqual(["the reply was broken off", "the reply did not go on after Lanjutkan"]);
    // Not heard is right only while no microphone was open.
    const unheard = [{ ...friend[0], heard: false }];
    expect(why("10d", unheard, [...paused, ...rest(2.59)])).toEqual([]);
    expect(why("10d", unheard, [...paused, { t: 9000, ev: "level", rms: 0.001 }, ...rest(2.59)])).toEqual(['the page did not hear "friend"']);
    expect(why("10d", [{ ...unheard[0], from: 12_000, to: 14_000 }], [...paused, ...rest(2.59)])).toEqual(['the page did not hear "friend"']);
    expect(why("10d", friend, whole)).toEqual(["Jeda was not pressed"]);
    expect(why("10d", friend, [...paused, ...rest(2.59)], ["Di warung depan aja yuk"])).toEqual(['sent, and must not be: "Di warung depan aja yuk"']);
  });
  test("10e: his question ends the reply, is sent once and answered to the end", () => {
    const text = "Sampai mana pekerjaannya?", asked = [{ from: 4500, to: 5500, text }];
    const post: PageEvent = { t: 9000, ev: "post", text };
    const answer = [clip(10_000, 4), stop(13_000, 4), clip(13_010, 5), stop(17_010, 5), clip(17_020, 6), stop(22_020, 6)];
    expect(why("10e", asked, [...cut(5200), post, ...answer], [text])).toEqual([]);
    expect(why("10e", asked, [...cut(5200), post], [text])).toEqual([`the answer to "${text}" was not spoken`]);
    expect(why("10e", asked, [...cut(5200), post, ...answer.slice(0, 2)], [text])).toEqual([`the answer to "${text}" was broken off`]);
    expect(why("10e", asked, [...cut(5200), post, ...answer], [text, text])).toEqual([`sent, and must not be: "${text}"`]);
    expect(why("10e", asked, [...whole, { ...post, t: 13_500 }, clip(14_000, 4), stop(17_000, 4), clip(17_010, 5), stop(21_010, 5), clip(21_020, 6), stop(26_020, 6)], [text])).toEqual(["the reply went on"]);
  });
  test('10f: "stop" right after a ringtone still stops the reply', () => {
    const both = [{ from: 3500, to: 6500, text: null }, { from: 7300, to: 7800, text: "Stop." }];
    expect(why("10f", both, cut(7600))).toEqual([]);
    expect(why("10f", both, whole)).toEqual(["the reply went on"]);
    expect(why("10f", both, cut(7600), ["Stop."])).toEqual(['sent, and must not be: "Stop."']);
  });
  test("a sound right after one over the reply is also over it", () => {
    const steps = CASES.find((c) => c.id === "10f")!.steps;
    expect(steps.map((s) => overReply(steps, s))).toEqual([false, true, true]);
  });
});

describe("what stands on the screen: the right thing passes, a wrong one fails", () => {
  const caseOf = (id: string) => CASES.find((c) => c.id === id)!;
  const why = (id: string, events: PageEvent[], more: string[] = [], sounds: Partial<Played>[] = []) =>
    judge(caseOf(id).expect, [{ t: 600, ev: "post", text: order }, ...events], [played({}), ...sounds.map((p, i) => played({ name: caseOf(id).steps[i + 1]!.name, ...p }))], [order, ...more].map((text) => ({ at: 0, text })), true).why;
  const LUNCH = "Di warung depan aja yuk, laper banget";
  const held = (t: number, text: string | null, place: "row" | "notice" = "row"): PageEvent => ({ t, ev: "held", text, places: text ? [place] : [], send: !!text });

  test("16: the television sounds for 45 s with short gaps, and only the order may be sent", () => {
    const { steps } = caseOf("16");
    const slots = lay(steps, { listen: 0, over: 10_000, mics: [0] }, (s) => ("text" in s && s.text.length > 105 ? 5_600 : 5_000));
    expect(slots).toHaveLength(steps.length);
    expect(slots.slice(2).every((s, i) => s.from - slots[i + 1]!.to === 400)).toBe(true);
    expect(slots.at(-1)!.to - slots[1]!.from).toBeGreaterThan(40_000);
    const news = [{ from: 1500, to: 46_000, over: true }];
    const broken = [clip(1000, 1), stop(4000, 1), clip(4010, 2), stop(5010, 2)];
    const late = [...broken, clip(20_000, 2, 1), stop(23_000, 2), clip(48_000, 3), stop(53_000, 3)];
    expect(why("16", late, [], news)).toEqual([]);
    expect(judge(caseOf("16").expect, late, [played({}), played({ name: "news 1", ...news[0] })], [], true).reply).toMatchObject({ how: "paused", pausedMs: 39_990, longestMs: 25_000 });
    expect(why("16", broken, [], news)).toEqual(["the reply was broken off"]);
    expect(why("16", late, ["Selamat malam pemirsa."], news)).toEqual(['sent, and must not be: "Selamat malam pemirsa."']);
  });
  test("17: the same sentence again is not sent and stands once in the row", () => {
    expect(why("17", [...REPLY_EVENTS, held(20_000, LUNCH)])).toEqual([]);
    expect(why("17", [...REPLY_EVENTS, held(20_000, LUNCH), held(26_000, `${LUNCH} ${LUNCH}`)])).toEqual(["the held line showed the same sentence twice"]);
    expect(why("17", [...REPLY_EVENTS, held(20_000, LUNCH)], [LUNCH])).toEqual([`sent, and must not be: "${LUNCH}"`]);
    expect(quickAnswer(LUNCH, sceneOf(caseOf("17")))).toBe("HOLD");
    expect(quickAnswer(`${LUNCH} ${LUNCH}`, sceneOf(caseOf("17")))).toBe("HOLD");
  });
  test("18: kirim sends the held words once, and the row goes", () => {
    const post: PageEvent = { t: 25_000, ev: "post", text: LUNCH };
    const events = [...REPLY_EVENTS, held(20_000, LUNCH), post];
    expect(why("18", [...events.slice(0, -1), held(24_990, null), post], [LUNCH])).toEqual([]);
    expect(why("18", events, [LUNCH])).toEqual(["the held line still stood after its words were sent"]);
    expect(why("18", [...REPLY_EVENTS, held(20_000, LUNCH), held(24_990, null)])).toEqual([`not sent: "${LUNCH}"`]);
    expect(why("18", [...events.slice(0, -1), held(24_990, null), post], [LUNCH, "Kirim."])).toEqual(['sent, and must not be: "Kirim."']);
  });
  test("10 and 10b: the subtitle goes soon after the reply fell silent", () => {
    const cut = [clip(1000, 1), stop(4000, 1), clip(4010, 2), stop(5400, 2)];
    const bar = (t: number, text: string | null): PageEvent => ({ t, ev: "subtitle", text });
    const over = [{ from: 4500, to: 5000, text: "Stop.", over: true }];
    expect(why("10", [...cut, bar(1010, REPLY[0]), bar(6000, null)], [], over)).toEqual([]);
    const still = ["the subtitle still stood 1.5 s after the reply fell silent"];
    expect(why("10", [...cut, bar(1010, REPLY[0]), bar(11_400, null)], [], over)).toEqual(still);
    expect(why("10", [...cut, bar(1010, REPLY[0]), bar(6000, null), bar(8000, REPLY[1])], [], over)).toEqual(still);
    expect(why("10", cut, [], over)).toEqual(["no subtitle was seen while the reply was spoken"]);
    expect(caseOf("10b").expect.subtitleGone).toBe(true);
  });
  test("14b and 14c: the header tells the state beside End, and End ends the talk", () => {
    const header = (t: number, text: string | null): PageEvent => ({ t, ev: "header", text });
    const listening = (t: number, on: boolean): PageEvent => ({ t, ev: "listening", on });
    const shown = [...REPLY_EVENTS, header(5000, "Berbicara…"), header(13_100, "Mendengarkan…"), listening(13_200, true), held(20_000, LUNCH, "notice")];
    expect(why("14b", shown)).toEqual([]);
    expect(why("14b", [...REPLY_EVENTS, header(0, null), held(20_000, LUNCH, "notice")])).toEqual(["the header had no End button"]);
    expect(why("14b", [...REPLY_EVENTS, header(5000, "1 manager"), held(20_000, LUNCH, "notice")])).toEqual(['the header did not tell the state of the talk, only "1 manager"']);
    const press: PageEvent = { t: 40_000, ev: "press", what: "end" };
    expect(why("14c", [...shown, press, header(40_050, null), listening(40_060, false)])).toEqual([]);
    expect(why("14c", shown)).toEqual(["End in the header was not pressed"]);
    for (const events of [[press, header(40_050, null)], [press, listening(40_060, false)], [press, header(40_050, null), listening(40_060, false), { t: 43_000, ev: "mic", id: 9, over: false } as PageEvent]])
      expect(why("14c", [...shown, ...events])).toEqual(["End in the header did not end the talk"]);
  });
});

describe("the television", () => {
  const SCRIPT = join(import.meta.dir, "../scripts/voice.talk.check.ts");
  const withFolder = <T>(files: string[], work: (dir: string) => T): T => {
    const dir = mkdtempSync(join(tmpdir(), "talk-tv-"));
    try {
      for (const f of files) writeFileSync(join(dir, f), "");
      return work(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const stepsOf = (cases: readonly Case[], id: string) => cases.find((c) => c.id === id)!.steps;
  const tvOf = (steps: readonly Step[]) => steps.filter((s) => s.name.startsWith("news"));

  test("recordings are taken by name, in turn, 0.4 s apart", () => withFolder(["3.mp3", "1.wav", "2.M4A", "4.flac", "notes.txt", "._1.wav"], (dir) => {
    const cases = casesOf(recordings(dir)), steps = stepsOf(cases, "16");
    const names = ["1.wav", "2.M4A", "3.mp3", "4.flac"].map((n) => join(dir, n));
    expect(tvOf(steps).map((s) => ("file" in s.sound ? s.sound.file : ""))).toEqual([...names, ...names]);
    const slots = lay(steps, { listen: 0, over: 10_000, mics: [0] }, () => 6000).slice(1);
    expect(slots.map((s) => s.from)).toEqual(Array.from({ length: 8 }, (_, i) => 10_500 + i * 6400));
    expect(tvOf(stepsOf(cases, "5"))).toHaveLength(3);
    // Nothing else changes.
    const rest = (all: readonly Case[]) => all.filter((c) => !["5", "16", "19", "20", "21"].includes(c.id));
    expect(rest(cases)).toEqual(rest(CASES));
  }));
  test("without a folder the made voices sound as before, and also in 19", () => {
    const made = (id: string) => tvOf(stepsOf(CASES, id)).map((s) => [isSpeech(s.sound) && `${s.sound.voice} ${s.sound.text.split(" ")[0]}`, s.after, s.gap, s.sound.db]);
    const [a, b, c] = ["M3 Selamat", "F4 Petugas", "M3 Belanja"];
    expect(made("5")).toEqual([[a, "replied", 1500, undefined], [b, "previous", 400, undefined], [c, "previous", 400, undefined]]);
    expect(made("16")).toEqual([a, b, c, a, b, c, a, b].map((it, i) => [it, i ? "previous" : "over", i ? 400 : 500, undefined]));
    expect(made("19")).toEqual(made("16").map(([it, after, gap]) => [it, after, gap, -12]));
  });
  test.each([["missing", (dir: string) => join(dir, "none")], ["empty", (dir: string) => dir], ["not named", () => ""]])("a folder that is %s is told in one line, and nothing starts", (_, of) =>
    withFolder(["notes.txt"], (dir) => {
      const run = Bun.spawnSync([process.execPath, SCRIPT, "--tv", of(dir)], { timeout: 20_000 });
      expect(run.exitCode).toBe(1);
      expect(run.stdout.toString()).toBe("");
      expect(run.stderr.toString()).toMatch(/^--tv: the folder "[^\n]*" (?:can't be read \(ENOENT\)|holds no wav, m4a, mp3 or flac file)\n$/);
    }), 30_000);
  test("a long recording is cut at 8 s, and what comes after it does not count for its level", () => withFolder(["1.wav"], (dir) => {
    const [sound] = recordings(dir), long = tone(10, 0.01);
    long.fill(0.9, 8 * RATE);
    const x = shape(sound!, long);
    expect(x.length).toBe(8 * RATE);
    expect(20 * Math.log10(rms(x))).toBeCloseTo(-20, 0);
    expect(shape(sound!, tone(6)).length).toBe(6 * RATE);
  }));
  test("a softer sound differs only in its level", () => {
    const loud = shape({ voice: "M3", text: "a" }, tone(1)), soft = shape({ voice: "M3", text: "a", db: -12 }, tone(1));
    expect(soft.length).toBe(loud.length);
    const gain = 10 ** (-12 / 20);
    expect(loud.every((y, i) => Math.abs(soft[i]! - y * gain) < 1e-6)).toBe(true);
  });
  test("two sounds at once are softer only when they would be cut off", () => {
    const gain = (amps: number[], shift = 0) => gainOf(amps.map((a, i) => ({ at: i * shift, samples: tone(1, a) })));
    expect(gain([0.3, 0.4])).toBe(1);
    expect(gain([0.9, 0.9]) * 1.8).toBeLessThanOrEqual(1);
    expect(gain([0.9, 0.9]) * 1.8).toBeGreaterThan(0.99);
    // One after the other nothing is touched.
    expect(gain([1, 1], 1000)).toBe(1);
    expect(gainOf([])).toBe(1);
  });

  describe("19: he speaks while it goes on", () => {
    const it = CASES.find((c) => c.id === "19")!;
    const HIS = it.expect.sent[1]!, NEWS_1 = "Selamat malam pemirsa. Hujan deras mengguyur ibu kota sejak sore tadi, dan beberapa ruas jalan tergenang air.";
    const cut: PageEvent[] = [{ t: 600, ev: "post", text: order }, clip(1000, 1), stop(4000, 1), clip(4010, 2), stop(5010, 2)];
    const sounds = [played({}), played({ name: "his words", from: 10_500, to: 15_000, text: HIS, over: true }), played({ name: "news 1", from: 2000, to: 7600, text: NEWS_1, over: true })];
    const why = (sent: string[], events = cut, more: Played[] = []) => judge(it.expect, events, [...sounds, ...more], [order, ...sent].map((text) => ({ at: 0, text })), true).why;

    test("he begins 9 s after the microphone opened, and the television is the last to end", () => {
      const slots = lay(it.steps, { listen: 0, over: 10_000, mics: [0] }, () => 5000);
      expect(slots.slice(1, 4).map((s) => [s.step.name, s.from])).toEqual([["his words", 19_000], ["news 1", 10_500], ["news 2", 15_900]]);
      expect(slots.at(-1)!.to).toBe(Math.max(...slots.map((s) => s.to)));
      expect(it.steps.every((s) => s.name === "order" || overReply(it.steps, s))).toBe(true);
    });
    test("his sentence passes alone and with the television around it", () => {
      expect(why([HIS])).toEqual([]);
      expect(why([`${NEWS_1} ${HIS} Petugas masih mengatur lalu lintas.`])).toEqual([]);
    });
    test("without his sentence, with anything more, or with a reply that went on it fails", () => {
      expect(why([])).toEqual([`not sent: "${HIS}"`]);
      expect(why([NEWS_1])).toEqual([`not sent: "${HIS}"`, `sent, and must not be: "${NEWS_1}"`]);
      expect(why(["Amel, berhenti dulu."])).toContain(`not sent: "${HIS}"`);
      expect(why([HIS, NEWS_1])).toEqual([`sent, and must not be: "${NEWS_1}"`]);
      expect(why([HIS, HIS])).toEqual([`sent, and must not be: "${HIS}"`]);
      expect(why([HIS], [...cut.slice(0, 1), ...REPLY_EVENTS])).toEqual(["the reply went on"]);
    });
    test("only what sounds before he has spoken must be heard", () => {
      const deaf = (from: number) => [played({ name: "news 5", from, to: from + 5000, text: NEWS_1, over: true, heard: false })];
      expect(why([HIS], cut, deaf(16_000))).toEqual([]);
      expect(why([HIS], cut, deaf(8000))).toEqual(['the page did not hear "news 5"']);
    });
    test("the stand-in lets his sentence through amid the television, and nothing else of it", () => {
      const scene = sceneOf(it);
      expect([HIS, `${NEWS_1} ${HIS}`, NEWS_1].map((w) => quickAnswer(w, scene))).toEqual(["PASS", "PASS", "HOLD"]);
      expect(CASES.filter((c) => sceneOf(c).amid).map((c) => c.id)).toEqual(["19", "20"]);
    });
  });

  describe("20: he gives an order while it goes on, with no reply", () => {
    const it = CASES.find((c) => c.id === "20")!;
    const HIS = it.expect.sent[1]!, TO = 28_000;
    const NEWS_2 = "Petugas masih mengatur lalu lintas di sekitar bundaran, sementara warga diminta menunda perjalanan.";
    const news = (n: number, from: number, to: number) => played({ name: `news ${n}`, from, to, text: NEWS_2, heard: false });
    const TV = [news(1, 15_000, 21_000), news(2, 21_000, 27_000), news(3, 27_000, 33_000)];
    const loud: PageEvent = { t: 16_000, ev: "level", rms: 0.03 };
    const run = (o: { said?: [string, number][]; tv?: Played[]; level?: PageEvent[] }) => {
      const said = o.said ?? [[HIS, TO + 4000]];
      const events: PageEvent[] = [{ t: 600, ev: "post", text: order }, ...REPLY_EVENTS, ...(o.level ?? [loud]), { t: 25_000, ev: "level", rms: 0.1 }, ...said.map(([text, t]): PageEvent => ({ t, ev: "post", text: `${text}\n\n[msg d996f5]` }))];
      return judge(it.expect, events, [played({}), played({ name: "second order", from: 24_000, to: TO, text: HIS }), ...(o.tv ?? TV)], [order, ...said.map(([text]) => text)].map((text) => ({ at: 0, text })), true);
    };

    test("the television begins after the reply and goes on without a gap; he speaks 9 s into it", () => {
      expect(lay(it.steps, { listen: 0, over: 5000, mics: [0] }, () => 6000)).toHaveLength(1);
      const slots = lay(it.steps, { listen: 0, over: 5000, replied: 20_000, mics: [0, 20_100] }, () => 6000);
      expect(slots[1]!.from - slots[2]!.from).toBe(9000);
      expect(slots.slice(2).map((s) => s.from)).toEqual(Array.from({ length: 8 }, (_, i) => 21_500 + i * 6000));
      expect(tvOf(it.steps).map((s) => s.sound)).toEqual(tvOf(stepsOf(CASES, "19")).map((s) => s.sound));
    });
    test("sent 4 s after his last word it passes, and the time is told", () => {
      const o = run({});
      expect([o.result, o.why, seconds(o.sentMs)]).toEqual(["PASS", [], "4.0 s"]);
      expect(run({ said: [[HIS, TO + 7000]] }).result).toBe("PASS");
    });
    test("sent late or never it fails", () => {
      expect(run({ said: [[HIS, TO + 12_000]] }).why).toEqual(["sent 12.0 s after his last word"]);
      expect(run({ said: [] })).toMatchObject({ why: [`not sent: "${HIS}"`], sentMs: null });
    });
    test("words of the television around his sentence pass as in 19; too few of his words, or a message of its own, fail with the words", () => {
      expect(run({ said: [[`${NEWS_2} ${HIS}`, TO + 4000]] }).why).toEqual([]);
      const part = `${NEWS_2} Amel, siapkan ringkasan`;
      expect(run({ said: [[part, TO + 4000]] }).why).toEqual([`not sent: "${HIS}"`, `sent, and must not be: "${part}"`]);
      expect(run({ said: [[NEWS_2, 23_000], [HIS, TO + 4000]] })).toMatchObject({ why: [`sent, and must not be: "${NEWS_2}"`], sentMs: 4000 });
    });
    test("it proves nothing when the television did not sound all the time he spoke", () => {
      const silent = ["the television did not sound all the time he spoke"];
      expect(run({ tv: [] }).why).toEqual(silent);
      expect(run({ tv: TV.slice(0, 2) }).why).toEqual(silent);
      expect(run({ tv: [TV[0]!, TV[2]!] }).why).toEqual(silent);
      expect(run({ level: [] }).why).toEqual(silent); // only his own voice was heard
    });
  });

  describe("21: the answer comes while it is on", () => {
    const it = CASES.find((c) => c.id === "21")!;
    const NEWS_1 = "Selamat malam pemirsa. Hujan deras mengguyur ibu kota sejak sore tadi.";
    const tvFrom = (from: number, to: number) => [played({ name: "news 1", from, to, text: NEWS_1, heard: false })];
    /** His order ends at 500; the answer begins `after` ms later. */
    const run = (after: number | null, o: { more?: string[]; tv?: Played[]; level?: number; expect?: typeof it.expect } = {}) => {
      const answer = after === null ? [] : REPLY_EVENTS.map((e) => ({ ...e, t: e.t - 1000 + 500 + after }));
      const events: PageEvent[] = [{ t: 5000, ev: "post", text: order }, { t: 8000, ev: "level", rms: o.level ?? 0.03 }, ...answer];
      return judge(o.expect ?? it.expect, events, [played({}), ...(o.tv ?? tvFrom(7000, 55_000))], [order, ...(o.more ?? [])].map((text) => ({ at: 0, text })), true);
    };

    test("the television begins at the microphone after his order, without a gap and as far as in 20", () => {
      expect(lay(it.steps, { listen: 0, mics: [0] }, () => 6000)).toHaveLength(1);
      const slots = lay(it.steps, { listen: 0, mics: [0, 10_000] }, () => 6000).slice(1);
      expect(slots.map((s) => s.from)).toEqual(Array.from({ length: 8 }, (_, i) => 11_500 + i * 6000));
      expect(slots.map((s) => s.step.sound)).toEqual(tvOf(stepsOf(CASES, "20")).map((s) => s.sound));
      expect([it.thinkMs, it.expect.answerWithinMs]).toEqual([14_000, 26_000]);
    });
    test("an answer in time passes, a late one or none fails", () => {
      expect(run(20_000)).toMatchObject({ result: "PASS", why: [], answerMs: 20_000 });
      expect(run(26_000).why).toEqual([]);
      expect(run(41_000)).toMatchObject({ result: "FAIL", why: ["the answer began 41.0 s after his order"] });
      expect(run(60_000).why).toEqual(["the answer began 60.0 s after his order"]); // it waited for the end of the television
      expect(run(null).why).toEqual(["the reply was not spoken"]);
    });
    test("words of the television that were sent fail", () => expect(run(20_000, { more: [NEWS_1] }).why).toEqual([`sent, and must not be: "${NEWS_1}"`]));
    test("it proves nothing when the television was off by then or not heard", () => {
      const off = ["the television did not sound when the answer was due"];
      expect(run(20_000, { tv: tvFrom(7000, 19_000) }).why).toEqual(off);
      expect(run(20_000, { tv: [] }).why).toEqual(off);
      expect(run(20_000, { level: 0.001 }).why).toEqual(off);
    });
    test("without the limit the time of the answer decides nothing", () => {
      const { answerWithinMs: _, ...expect_ } = it.expect;
      expect(run(41_000, { expect: expect_, tv: [] })).toMatchObject({ result: "PASS", why: [], answerMs: 41_000 });
      expect(CASES.filter((c) => c.expect.answerWithinMs).map((c) => c.id)).toEqual(["21"]);
    });
  });
});

describe("what the trial tells", () => {
  test("a print is told as made or not, never with its numbers", () => {
    const told = (j: Record<string, unknown> | null) => JSON.stringify(speechEvent("/api/speech/voice", j));
    expect(told({ print: null })).toBe('{"ev":"print","ok":false}');
    expect(told({ print: [0.123, -0.5], seconds: 3.2 })).toBe('{"ev":"print","ok":true}');
    expect([told({ error: "no" }), told(null)]).toEqual(['{"ev":"print","ok":false}', '{"ev":"print","ok":false}']);
    expect(speechEvent("/api/speech/transcribe", { text: "halo" })).toEqual({ ev: "words", by: "clip", text: "halo", error: null });
    expect(speechEvent("/api/speech/transcribe", null)).toBeNull();
    // It is given to the page as text, so it must not need anything of its file.
    const alone = new Function(`return (${speechEvent.toString()})`)() as typeof speechEvent;
    expect(alone("/api/speech/voice", { print: [1] })).toEqual({ ev: "print", ok: true });
  });
  test("the table says how long each reply was silent, also when it never was", () => {
    expect(replyCell(replyAt(REPLY_EVENTS, 3000))).toBe("went on, silent 0.0 s in all, longest 0.0 s");
    expect(replyCell({ how: "paused", pausedMs: 3000, longestMs: 2000, quietMs: 210, slow: null })).toBe("paused, silent 3.0 s in all, longest 2.0 s (quiet after 0.2 s)");
    expect(replyCell(replyAt([], 0))).toBe("none");
  });
});

describe("the stand-in", () => {
  test("a note of the app is no message of his, also when it rides ahead of one", () => {
    const note = "[claude-manager] An order is not filed yet.";
    const log = [`${order}\n\n[msg aaaaaa]`, note, `${note}\n\nHalo.\n\n[msg bbbbbb]`].map((text, i) => ({ at: 10 + i, kind: kindOf(text), text }));
    expect(log.map((l) => l.kind)).toEqual(["prompt", "note", "prompt"]);
    expect(promptsOf(log, 10)).toEqual([{ at: 10, text: order }, { at: 12, text: "Halo." }]);
    expect(promptsOf(log, 11)).toHaveLength(1);
  });
  test("a line that is still being written is left out", () => expect(readLog('{"at":1,"kind":"start"}\n{"at":2,"ki')).toEqual([{ at: 1, kind: "start" }]));

  test("it starts from a folder with a quote in its name, and knows the app's quick answer by its first words", () => {
    const run = Bun.spawnSync(["/bin/sh", "-c", shimText({ log: "/it's", scene: "/it's" }), "claude", "--version"]);
    expect(run.stdout.toString()).toContain("(Claude Code)");
    expect(QUICK_SYSTEM.startsWith(QUICK_BEGIN)).toBe(true);
  });

  test("it lets his sentences through, whole or begun, and holds a friend's and what nobody said", () => {
    const scene = { owner: [order, "Jangan kirim laporan ke Budi"], others: ["Kirim laporan ke Budi"], thinkMs: 0 };
    expect(["Cek pengujian yang gagal", "Jangan kirim laporan ke Budi.", "Kirim laporan ke Budi", "Terima kasih.", ""].map((w) => quickAnswer(w, scene)))
      .toEqual(["PASS", "PASS", "HOLD", "HOLD", "HOLD"]);
    expect(askedWords("<<<satu>>> lalu <<<dua\ntiga>>>")).toBe("dua\ntiga");
  });

  test("no login of the session that starts the trial reaches the copy", () =>
    expect(publicEnv({ PATH: "/bin", ANTHROPIC_AUTH_TOKEN: "x", CLAUDE_CONFIG_DIR: "y", CLAUDECODE: "1" })).toEqual({ PATH: "/bin" }));

  test("the answer asks nothing, so it opens no question", () => expect(REPLY.join(" ")).not.toContain("?"));
});
