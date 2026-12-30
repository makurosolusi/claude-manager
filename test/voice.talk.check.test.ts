// The pure parts of scripts/voice.talk.check.ts: when a sound is laid, what the microphone file holds, and what a case's events say.
import { describe, expect, test } from "bun:test";
import { CASES, lay } from "../scripts/voice.talk/cases.ts";
import { askedWords, QUICK_BEGIN, quickAnswer, readLog, REPLY, shimText } from "../scripts/voice.talk/claude.ts";
import { publicEnv } from "../scripts/voice.talk/home.ts";
import { alike, heardSounds, judge, ownWords, replyAt, turnsOf, type PageEvent, type Played } from "../scripts/voice.talk/judge.ts";
import { level, RATE, readWav, render, wavOf } from "../scripts/voice.talk/sounds.ts";
import { toneResult } from "../scripts/voice.talk/tones.ts";
import { QUICK_SYSTEM } from "../src/voice/quick.words.ts";

const rms = (x: Float32Array) => Math.sqrt(x.reduce((s, y) => s + y * y, 0) / x.length);
const tone = (seconds: number, amp = 0.5) => Float32Array.from({ length: seconds * RATE }, (_, i) => amp * Math.sin(i / 10));

/** A reply of three clips from 1000 on, spoken to its end at 13000. */
const REPLY_EVENTS: PageEvent[] = [
  { t: 1000, ev: "clip", clip: 1, from: 0, seconds: 3 }, { t: 4000, ev: "clipOver", clip: 1 },
  { t: 4010, ev: "clip", clip: 2, from: 0, seconds: 4 }, { t: 8010, ev: "clipOver", clip: 2 },
  { t: 8020, ev: "clip", clip: 3, from: 0, seconds: 5 }, { t: 13_020, ev: "clipOver", clip: 3 }, { t: 13_021, ev: "clipOver", clip: 3 },
];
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
  test("it went on", () => expect(replyAt(REPLY_EVENTS, 3000)).toEqual({ how: "went on", pausedMs: 0, quietMs: null }));
  test("none played", () => expect(replyAt(REPLY_EVENTS, 20_000).how).toBe("none"));
  test("it was broken off in the middle of a clip", () => {
    const cut: PageEvent[] = [...REPLY_EVENTS.slice(0, 3), { t: 5000, ev: "clipOver", clip: 2 }];
    expect(replyAt(cut, 4500)).toEqual({ how: "broken off", pausedMs: 0, quietMs: 500 });
  });
  test("it was broken off between two sentences", () => expect(replyAt(REPLY_EVENTS.slice(0, 2), 3500).how).toBe("broken off"));
  test("it paused and went on where it was", () => {
    const paused: PageEvent[] = [
      ...REPLY_EVENTS.slice(0, 3), { t: 5010, ev: "clipOver", clip: 2 },
      { t: 8010, ev: "clip", clip: 2, from: 1, seconds: 4 }, { t: 11_010, ev: "clipOver", clip: 2 },
      { t: 11_020, ev: "clip", clip: 3, from: 0, seconds: 5 }, { t: 16_020, ev: "clipOver", clip: 3 },
    ];
    expect(replyAt(paused, 4800)).toEqual({ how: "paused", pausedMs: 3000, quietMs: 210 });
  });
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
    expect(verdict({ sent: [order, order] }).pass).toBe(false);
    expect(verdict({ sent: [order, "Terima kasih."] }).why).toEqual(['sent, and must not be: "Terima kasih."']);
    expect(verdict({ sent: [] }).why).toEqual([`not sent: "${order}"`]);
  });
  test("the wrong order fails", () => expect(verdict({ expect: { sent: ["satu dua tiga", order] }, sent: [order, "satu dua tiga"] }).pass).toBe(false));
  test("nothing heard, or a log that did not run, proves nothing", () => {
    expect(verdict({ played: [played({ heard: false })] }).why).toEqual(['the page did not hear "order"']);
    expect(verdict({ log: false }).pass).toBe(false);
  });
  test("a missing held line and a first reply that broke off by itself fail", () => {
    expect(verdict({ expect: { sent: [order], held: ["makan siang di mana"] } }).pass).toBe(false);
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
    expect(verdict({ expect: { sent: [no] }, played: said, sent: [yes] }).pass).toBe(false);
    expect(verdict({ expect: { sent: [no] }, played: said, sent: [no] }).pass).toBe(true);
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
  });
});

describe("the stand-in", () => {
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
