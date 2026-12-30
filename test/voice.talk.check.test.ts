// The pure parts of scripts/voice.talk.check.ts: when a sound is laid, what the microphone file holds, and what a case's events say.
import { describe, expect, test } from "bun:test";
import { CASES, lay, overReply, sceneOf } from "../scripts/voice.talk/cases.ts";
import { askedWords, kindOf, promptsOf, QUICK_BEGIN, quickAnswer, readLog, shimText } from "../scripts/voice.talk/claude.ts";
import { publicEnv } from "../scripts/voice.talk/home.ts";
import { alike, heardSounds, judge, lastIsWhole, ownWords, REPLY, replyAt, turnsOf, type PageEvent, type Played } from "../scripts/voice.talk/judge.ts";
import { level, RATE, readWav, render, wavOf } from "../scripts/voice.talk/sounds.ts";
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

  test("a microphone hears what comes after it opened, the rest of what sounds already, and the room", () => {
    const at = (x: Float32Array, second: number) => rms(x.subarray(second * RATE, (second + 1) * RATE));
    const x = render([{ at: 0, samples: tone(2) }, { at: 3000, samples: tone(1) }], 1000, 4);
    expect([0, 1, 2, 3].map((s) => at(x, s) > 0.1)).toEqual([true, false, true, false]);
    expect(at(x, 3)).toBeGreaterThan(0.0005);
    expect(at(x, 3)).toBeLessThan(0.003);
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
