import { expect, test } from "bun:test";
import { existsSync, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { blended, createSpeaker, SPEAK_LANGUAGES, VOICES, withBlended, type TtsDeps, type Voice } from "../src/speech/local/local.tts.ts";
import { EngineError } from "../src/speech/local/local.types.ts";

// The voice is made up: the addon is never loaded and nothing is fetched.

const SECRET = "rahasia sekali";

interface Said {
  text: string;
  sid: number;
  speed: number;
  lang: string;
  steps: number;
}

/** A speaker over a made-up voice; `gate` holds a sentence until the test lets it go. */
function setup(o: Partial<TtsDeps> & { sound?: (text: string) => Float32Array; gate?: () => Promise<void> } = {}) {
  const seen = { said: [] as Said[], files: 0, loads: 0, closed: 0, going: [] as boolean[], log: [] as string[] };
  const voice: Voice = {
    async say(text, how, keepGoing) {
      seen.said.push({ text, ...how });
      seen.log.push(`start ${text}`);
      await o.gate?.();
      await Bun.sleep(1);
      seen.going.push(keepGoing());
      seen.log.push(`end ${text}`);
      return { samples: o.sound?.(text) ?? new Float32Array([0.5, -0.5]), rate: 44_100 };
    },
    close: () => void seen.closed++,
  };
  const speaker = createSpeaker({
    files: async (signal) => {
      seen.files++;
      return o.files ? o.files(signal) : {};
    },
    load: async (files) => {
      seen.loads++;
      await Bun.sleep(5);
      return o.load ? o.load(files) : voice;
    },
    ...(o.freeAfterMs === undefined ? {} : { freeAfterMs: o.freeAfterMs }),
    ...(o.now ? { now: o.now } : {}),
  });
  return { speaker, seen, voice };
}

const ask = (body: unknown, signal?: AbortSignal) =>
  new Request("http://127.0.0.1/v1/audio/speech", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), signal });

async function failure(work: Promise<unknown>): Promise<EngineError> {
  const err = await work.then(() => null, (e) => e);
  expect(err).toBeInstanceOf(EngineError);
  return err as EngineError;
}

async function until(done: () => boolean) {
  while (!done()) await Bun.sleep(1);
}

test("a sentence becomes a WAV of the voice's sound", async () => {
  const { speaker, seen } = setup({ sound: () => new Float32Array(1_000).fill(0.5) });
  const res = await speaker.speak(ask({ model: "m", input: "Sudah selesai.", voice: "F3", lang: "id", response_format: "mp3" }));
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("audio/wav");
  const wav = new Uint8Array(await res.arrayBuffer());
  expect(new TextDecoder().decode(wav.subarray(0, 4))).toBe("RIFF");
  expect(new DataView(wav.buffer).getUint32(24, true)).toBe(44_100);
  expect(new Int16Array(wav.buffer, 44)[0]).toBe(16384);
  expect(seen.said).toEqual([{ text: "Sudah selesai.", sid: 2, speed: 0.95, lang: "id", steps: 6 }]);
});

test("voice, speed and language are read leniently", async () => {
  const { speaker, seen } = setup();
  for (const body of [
    {},
    { voice: "" },
    { voice: "alloy" },
    { voice: "f3 " },
    { voice: VOICES[9], speed: 0.1, lang: "id-ID" },
    { speed: 9, lang: "ms-MY" },
    { speed: 1.2, language: "EN_us" },
    { speed: "1.4", lang: "" },
  ]) await speaker.speak(ask({ input: "  Halo.  ", ...body }));
  expect(seen.said.map((s) => [s.sid, s.speed, s.lang])).toEqual([
    [0, 0.95, "id"],
    [0, 0.95, "id"],
    [0, 0.95, "id"],
    [2, 0.95, "id"],
    [9, 0.7, "id"],
    [0, 1.5, "id"],
    [0, 1.2, "en"],
    [0, 0.95, "id"],
  ]);
  expect(seen.said.every((s) => s.text === "Halo.")).toBe(true);
  expect(seen.loads).toBe(1);
  expect(SPEAK_LANGUAGES).toHaveLength(31);
});

test("a request that can't be spoken is refused before anything is fetched", async () => {
  const { speaker, seen } = setup();
  for (const body of [{}, { input: 5 }, { input: "   " }, "null", "[]"]) {
    const err = await failure(speaker.speak(ask(body)));
    expect([err.status, err.message]).toEqual([400, "There is nothing to say."]);
  }
  const notJson = await failure(speaker.speak(ask(`${SECRET} {`)));
  expect([notJson.status, notJson.message]).toEqual([400, "Send what to say as JSON."]);
  const long = await failure(speaker.speak(ask({ input: "a".repeat(5001) })));
  expect(long.status).toBe(413);
  expect(long.message).toContain("5,000");
  const thai = await failure(speaker.speak(ask({ input: SECRET, lang: "th" })));
  expect(thai.status).toBe(400);
  expect(thai.message).toContain("en, ko, ja");
  expect(thai.message).not.toContain(SECRET);
  expect(seen.files).toBe(0);
  expect((await speaker.speak(ask({ input: "a".repeat(5000) }))).status).toBe(200);
});

test("two requests at once load once and are spoken one after the other", async () => {
  const { speaker, seen } = setup({ sound: (text) => new Float32Array(text === "satu" ? 1 : 2) });
  const [a, b] = await Promise.all([speaker.speak(ask({ input: "satu" })), speaker.speak(ask({ input: "dua", voice: "M1" }))]);
  expect([(await a.arrayBuffer()).byteLength, (await b.arrayBuffer()).byteLength]).toEqual([46, 48]);
  expect(seen.loads).toBe(1);
  expect(seen.log).toEqual(["start satu", "end satu", "start dua", "end dua"]);
});

test("a caller who hangs up while speaking stops the voice and the next one is served", async () => {
  const gate = Promise.withResolvers<void>();
  let held = true;
  const { speaker, seen } = setup({ gate: async () => void (held && (await gate.promise)) });
  const gone = new AbortController();
  const why = new Error("hung up");
  const first = speaker.speak(ask({ input: "satu" }, gone.signal)).catch((e) => e);
  await until(() => seen.said.length === 1);
  const second = speaker.speak(ask({ input: "dua" }));
  gone.abort(why);
  held = false;
  gate.resolve();
  expect(await first).toBe(why);
  expect((await second).status).toBe(200);
  expect(seen.going).toEqual([false, true]);
  expect([seen.loads, seen.closed]).toEqual([1, 0]);
});

test("a caller who hangs up while waiting is never spoken", async () => {
  const gate = Promise.withResolvers<void>();
  const { speaker, seen } = setup({ gate: () => gate.promise });
  const first = speaker.speak(ask({ input: "satu" }));
  await until(() => seen.said.length === 1);
  const gone = new AbortController();
  const why = new Error("hung up");
  const second = speaker.speak(ask({ input: "dua" }, gone.signal)).catch((e) => e);
  await Bun.sleep(5);
  gone.abort(why);
  expect(await second).toBe(why);
  const third = speaker.speak(ask({ input: "tiga" }));
  gate.resolve();
  expect([(await first).status, (await third).status]).toEqual([200, 200]);
  expect(seen.said.map((s) => s.text)).toEqual(["satu", "tiga"]);
});

test("a caller who hangs up during a long download leaves the line", async () => {
  let ready = false;
  const { speaker, seen } = setup({ files: () => (ready ? Promise.resolve({}) : new Promise(() => {})) });
  const gone = new AbortController();
  const why = new Error("hung up");
  const first = speaker.speak(ask({ input: "satu" }, gone.signal)).catch((e) => e);
  await until(() => seen.files === 1);
  gone.abort(why);
  expect(await first).toBe(why);
  ready = true;
  expect((await speaker.speak(ask({ input: "dua" }))).status).toBe(200);
});

test("files that are not here are passed on and asked for again", async () => {
  const missing = new EngineError(503, "Not here yet.");
  let fail = true;
  const { speaker, seen } = setup({
    files: async () => {
      if (fail) throw missing;
      return {};
    },
  });
  expect(await failure(speaker.speak(ask({ input: "satu" })))).toBe(missing);
  fail = false;
  expect((await speaker.speak(ask({ input: "dua" }))).status).toBe(200);
  expect([seen.files, seen.loads]).toEqual([2, 1]);
});

test("a failed load says nothing of the text and the next request loads afresh", async () => {
  let fail = true;
  const made = setup({
    load: async () => {
      if (fail) throw new TypeError(SECRET);
      return made.voice;
    },
  });
  const err = await failure(made.speaker.speak(ask({ input: SECRET })));
  expect([err.status, err.message]).toEqual([500, "The voice on this computer could not be started (TypeError)."]);
  fail = false;
  expect((await made.speaker.speak(ask({ input: "dua" }))).status).toBe(200);
  expect(made.seen.loads).toBe(2);
});

test("a sentence that throws or gives no sound drops the voice", async () => {
  const { speaker, seen } = setup({
    sound: (text) => {
      if (text === SECRET) throw new RangeError(text);
      return new Float32Array(text === "diam" ? 0 : 2);
    },
  });
  const thrown = await failure(speaker.speak(ask({ input: SECRET })));
  expect([thrown.status, thrown.message]).toEqual([500, "The voice on this computer could not say this (RangeError)."]);
  const silent = await failure(speaker.speak(ask({ input: "diam" })));
  expect([silent.status, silent.message]).toEqual([500, "The voice on this computer made no sound."]);
  expect((await speaker.speak(ask({ input: "dua" }))).status).toBe(200);
  expect([seen.loads, seen.closed]).toEqual([3, 2]);
});

/** A sentence of exactly 100 characters, its space after it not counted. */
const hundred = (start: string) => `${start} ${"a".repeat(98 - start.length)}.`;
const THREE = [hundred("Satu"), hundred("Dua"), hundred("Tiga")];

test("long sentences are said one by one and their sounds joined", async () => {
  const { speaker, seen } = setup({ sound: (text) => new Float32Array(text.startsWith("Satu") ? 10 : text.startsWith("Dua") ? 20 : 30) });
  const res = await speaker.speak(ask({ input: THREE.join(" ") }));
  const samples = new Int16Array(await res.arrayBuffer(), 44);
  expect(THREE.map((s) => s.length)).toEqual([100, 100, 100]);
  expect(seen.said.map((s) => s.text)).toEqual(THREE);
  expect(samples.length).toBe(60);
});

const RATE = 44_100;
const at = (seconds: number) => Math.round(seconds * RATE);
/** Silence, an optional quiet hiss (5 % of the tone), 0.3 s of tone, silence. */
function padded(before: number, after: number, hiss = 0): Float32Array {
  const sound = new Float32Array(at(before) + at(hiss) + at(0.3) + at(after));
  sound.fill(0.025, at(before), at(before) + at(hiss));
  sound.fill(0.5, at(before) + at(hiss), at(before) + at(hiss) + at(0.3));
  return sound;
}

async function spoken(input: string, sound: (text: string) => Float32Array): Promise<Int16Array> {
  const { speaker } = setup({ sound });
  return new Int16Array(await (await speaker.speak(ask({ input }))).arrayBuffer(), 44);
}

/** Seconds of silence or hiss before the tone, and after it. */
function around(samples: Int16Array): [number, number] {
  const tone = (v: number) => v > 8_000;
  return [samples.findIndex(tone) / RATE, (samples.length - 1 - samples.findLastIndex(tone)) / RATE];
}

test("60 ms before the words; after them the rest, cut or filled with silence to the same length", async () => {
  const whole = at(0.06) + at(0.3) + at(0.36 + 5 * 0.0012);
  for (const after of [0.03, 0.7]) {
    const samples = await spoken("Halo.", () => padded(0.5, after));
    expect(samples.length).toBe(whole);
    expect(Math.abs(around(samples)[0] - 0.06)).toBeLessThan(0.01);
  }
});

test("the rest fits the piece's last mark, and its length after a sentence or a question", async () => {
  for (const [text, rest] of [
    ["Benarkah?", 0.55 + 9 * 0.0012],
    ["هل؟", 0.55 + 3 * 0.0012],
    ['Dia bilang "halo!"', 0.36 + 18 * 0.0012],
    ["（はい。）", 0.36 + 5 * 0.0012],
    ["नमस्ते।", 0.36 + 7 * 0.0012],
    [hundred("Satu"), 0.36 + 0.12],
    [`Satu ${"a".repeat(200)}.`, 0.36 + 0.16],
    ["Nah...", 0.55],
    ["Nah…", 0.55],
    ["Catatan:", 0.33],
    ["Baik,", 0.25],
    ["Baik;", 0.25],
    ["Halo, saya", 0.12],
  ] as const) {
    const samples = await spoken(text, () => padded(0.5, 0.7));
    expect([text, samples.length]).toEqual([text, at(0.06) + at(0.3) + at(rest)]);
  }
});

test("shorter silence before the words is kept, and only silence is left unchanged", async () => {
  expect((await spoken("Halo.", () => padded(0.02, 0.03))).length).toBe(at(0.02) + at(0.3) + at(0.366));
  expect((await spoken("Halo.", () => new Float32Array(1_000))).length).toBe(1_000);
});

test("a sound that ends loud fades out before the silence that fills its rest", async () => {
  const samples = await spoken("Halo.", () => new Float32Array(at(0.3)).fill(0.5));
  expect(samples.length).toBe(at(0.3) + at(0.366));
  expect([samples[at(0.3) - 1000], samples[at(0.3) - 1], samples[at(0.3)]]).toEqual([16384, 0, 0]);
});

test("a quiet sound before the loud one is part of the word, and a cut edge fades", async () => {
  const samples = await spoken("Sudah.", () => padded(0.5, 0.7, 0.1));
  expect(Math.abs(around(samples)[0] - 0.16)).toBeLessThan(0.01); // 60 ms, then the 100 ms hiss
  expect(samples[0]).toBe(0);
  const long = await spoken("Halo.", () => new Float32Array(at(1)).fill(0.5, 0, at(0.3)).fill(0.001, at(0.3)));
  expect(long.at(-1)).toBe(0); // the faint rest was cut and faded out
  expect(long[0]).toBe(16384); // nothing was cut at the start, so no fade there
});

test("every piece is trimmed, also between the inner ones", async () => {
  const samples = await spoken(THREE.join(" "), () => padded(0.5, 0.7));
  expect(samples.length).toBe(3 * (at(0.06) + at(0.3) + at(0.48)));
});

test("warm loads the voice once, also when asked twice at once, and says why it could not", async () => {
  const { speaker, seen } = setup();
  await Promise.all([speaker.warm(), speaker.warm()]);
  await speaker.speak(ask({ input: "Halo." }));
  expect([seen.files, seen.loads, seen.said.length]).toEqual([1, 1, 1]);
  const broken = setup({ load: async () => Promise.reject(new TypeError("inside")) });
  expect((await failure(broken.speaker.warm())).status).toBe(500);
});

test("one sentence a piece; short ones and marks are joined, and a long one stays whole", async () => {
  const { speaker, seen } = setup();
  const said = async (input: string, lang = "id") => {
    seen.said.length = 0;
    await speaker.speak(ask({ input, lang }));
    return seen.said.map((s) => s.text);
  };
  expect(await said("Sudah selesai. Saya lanjut.")).toEqual(["Sudah selesai. Saya lanjut."]);
  expect(await said("a".repeat(5000))).toEqual(["a".repeat(5000)]);
  expect(await said(`...\n${THREE[0]}\n!!!\n${THREE[1]} ?!`)).toEqual([`...\n${THREE[0]}\n!!!`, `${THREE[1]} ?!`]);
  expect(await said(`${THREE[0]}\n2026.`)).toEqual([`${THREE[0]}\n2026.`]);
  expect(await said(`Oke. ${THREE[0]} ${THREE[1]}`)).toEqual([`Oke. ${THREE[0]}`, THREE[1]!]);
  const two = ["Ini kalimat pertama yang cukup panjang.", "Ini kalimat kedua yang cukup panjang."];
  expect(await said(two.join(" "))).toEqual(two);
  const done = ["Pekerjaan yang pertama sudah selesai.", "Andi sedang melanjutkan sisanya."];
  expect(await said(done.join(" "))).toEqual(done);
  // The full stop of an abbreviation ends no piece; what follows is long enough to be a piece of its own.
  for (const [input, lang] of [
    ["Besok pagi saya akan bertemu dengan dr. Andi di rumah sakit.", "id"],
    ["Besok pagi saya akan bertemu dengan dr. Andi di rumah sakit umum daerah.", "id"],
    ["Surat itu sudah saya kirimkan ke PT. Maju Bersama Sejahtera Abadi Sentosa.", "id"],
    ["Kantor barunya sekarang pindah ke Jl. Merdeka Selatan nomor dua belas.", "id"],
    ["Tomorrow morning I am going to meet Mr. Smith at the city hospital downtown.", "en"],
  ] as const) expect(await said(input, lang)).toEqual([input]);
  expect(await said("dr.")).toEqual(["dr."]);
  for (const input of ["...", " ?! - "]) {
    const err = await failure(speaker.speak(ask({ input })));
    expect([err.status, err.message]).toEqual([400, "There is nothing to say."]);
  }
});

test("after a hang-up no further piece is said and the next caller is served", async () => {
  const gate = Promise.withResolvers<void>();
  let held = true;
  const { speaker, seen } = setup({ gate: async () => void (held && (await gate.promise)) });
  const gone = new AbortController();
  const why = new Error("hung up");
  const first = speaker.speak(ask({ input: THREE.join(" ") }, gone.signal)).catch((e) => e);
  await until(() => seen.said.length === 1);
  const second = speaker.speak(ask({ input: "dua" }));
  gone.abort(why);
  held = false;
  gate.resolve();
  expect(await first).toBe(why);
  expect((await second).status).toBe(200);
  expect(seen.said.map((s) => s.text)).toEqual([THREE[0]!, "dua"]);
});

test("a voice nobody used for a while leaves the memory, never under a sentence or one that waits; the next one loads it again", async () => {
  let gate = Promise.withResolvers<void>();
  const { speaker, seen } = setup({ freeAfterMs: 20, gate: () => gate.promise });
  const first = speaker.speak(ask({ input: "satu" }));
  const second = speaker.speak(ask({ input: "dua" }));
  await until(() => seen.said.length === 1);
  await Bun.sleep(40);
  expect(seen.closed).toBe(0); // one is spoken, one waits
  gate.resolve();
  gate = Promise.withResolvers<void>();
  await first;
  await until(() => seen.said.length === 2);
  await Bun.sleep(40);
  expect([seen.closed, seen.loads]).toEqual([0, 1]);
  gate.resolve();
  await second;
  expect(seen.closed).toBe(0);
  await until(() => seen.closed === 1);
  expect((await speaker.speak(ask({ input: "tiga" }))).status).toBe(200);
  expect(seen.loads).toBe(2);
});

test("close waits for the sentence, frees the voice once, and harms nothing otherwise", async () => {
  const gate = Promise.withResolvers<void>();
  const { speaker, seen } = setup({ gate: () => gate.promise });
  speaker.close();
  speaker.close();
  const first = speaker.speak(ask({ input: "satu" }));
  await until(() => seen.files === 1); // the voice is still loading
  speaker.close();
  speaker.close();
  await until(() => seen.said.length === 1);
  expect(seen.closed).toBe(0);
  gate.resolve();
  expect((await first).status).toBe(200);
  await until(() => seen.closed === 1);
  await Bun.sleep(5);
  expect(seen.closed).toBe(1);
  expect((await speaker.speak(ask({ input: "dua" }))).status).toBe(200);
  expect(seen.loads).toBe(2);
});

/** A speaker on the test's own clock: work takes `pace` ms per character and step, each piece gives `seconds` of sound. */
function timed(pace: number) {
  const clock = { ms: 0, seconds: 5 };
  const made = setup({
    now: () => clock.ms,
    sound: (text) => {
      if (text.startsWith("Gagal")) throw new RangeError("inside");
      clock.ms += text.length * made.seen.said.at(-1)!.steps * pace;
      return new Float32Array(clock.seconds * RATE);
    },
  });
  /** The steps the request's first piece was made with. */
  const steps = async (input = "a".repeat(80)) => {
    const from = made.seen.said.length;
    await made.speaker.speak(ask({ input }));
    return made.seen.said[from]!.steps;
  };
  return { ...made, clock, steps };
}

test("8 steps only when the sound before plays long enough for the work at the known pace", async () => {
  for (const [pace, second] of [[3, 8], [6, 6]] as const) {
    const { clock, steps } = timed(pace);
    expect(await steps()).toBe(6); // nothing is playing
    clock.ms += 1_000;
    expect(await steps()).toBe(second);
    clock.ms += 60_000; // all of it was heard
    expect(await steps()).toBe(6);
  }
});

test("sound adds up, and no more than 30 seconds of one request is counted", async () => {
  const two = timed(3);
  two.clock.seconds = 2;
  await two.steps();
  await two.steps();
  expect(await two.steps()).toBe(8); // 2 s of one alone would not cover 2.4 s
  for (const [later, expected] of [[27_000, 8], [29_000, 6]] as const) {
    const long = timed(3);
    long.clock.seconds = 60;
    await long.steps();
    const made = long.clock.ms;
    long.clock.seconds = 0.001;
    while (long.clock.ms + 1_900 < made + later) {
      long.clock.ms += 1_900; // the same answer goes on
      await long.steps("a");
    }
    long.clock.ms = made + later;
    expect(await long.steps()).toBe(expected);
  }
});

test("a request long after the last sound is a new answer and starts quick", async () => {
  for (const [later, expected] of [[500, 8], [2_001, 6]] as const) {
    const { clock, steps } = timed(3);
    clock.seconds = 60;
    await steps();
    clock.ms += later;
    expect([later, await steps()]).toEqual([later, expected]);
  }
});

test("after a hang-up nothing is left to play, and a failed request is not counted", async () => {
  const hung = timed(3);
  await hung.steps();
  const gone = new AbortController();
  const left = hung.speaker.speak(ask({ input: "satu" }, gone.signal)).catch((e) => e);
  await Bun.sleep(0); // it is in line
  gone.abort(new Error("hung up"));
  expect((await left).message).toBe("hung up");
  expect(await hung.steps()).toBe(6);

  const failed = timed(3);
  await failed.steps();
  failed.clock.ms += 10_000; // all of it was heard
  await failure(failed.speaker.speak(ask({ input: `${THREE[0]} Gagal ${"a".repeat(40)}.` })));
  expect(await failed.steps()).toBe(6);
});

const VOICE_BYTES = 517_168;
const SECOND_BLOCK = 48 + 10 * 12_800 * 4;
/** A voice file of the right layout: every number of voice `sid` is sid + 1 in the first block, 100 + sid in the second. */
function voiceFile(): Uint8Array<ArrayBuffer> {
  const file = new Uint8Array(VOICE_BYTES);
  const view = new DataView(file.buffer);
  [10, 50, 256, 10, 8, 16].forEach((n, i) => view.setBigInt64(i * 8, BigInt(n), true));
  for (let sid = 0; sid < 10; sid++) {
    for (let i = 0; i < 12_800; i++) view.setFloat32(48 + (sid * 12_800 + i) * 4, sid + 1, true);
    for (let i = 0; i < 128; i++) view.setFloat32(SECOND_BLOCK + (sid * 128 + i) * 4, 100 + sid, true);
  }
  return file;
}

test("the other voices carry 30 % of F1 or M1, in both blocks", () => {
  const file = voiceFile();
  const mixed = blended(file)!;
  const view = new DataView(mixed.buffer);
  const first = (sid: number) => view.getFloat32(48 + sid * 12_800 * 4, true);
  const second = (sid: number) => view.getFloat32(SECOND_BLOCK + sid * 128 * 4, true);
  expect(first(1)).toBeCloseTo(0.7 * 2 + 0.3 * 1, 5);
  expect(first(9)).toBeCloseTo(0.7 * 10 + 0.3 * 6, 5);
  expect(second(1)).toBeCloseTo(0.7 * 101 + 0.3 * 100, 4);
  expect(second(9)).toBeCloseTo(0.7 * 109 + 0.3 * 105, 4);
  for (const sid of [0, 5]) {
    for (const [from, size] of [[48, 12_800 * 4], [SECOND_BLOCK, 128 * 4]] as const) {
      const part = (bytes: Uint8Array) => Buffer.from(bytes.subarray(from + sid * size, from + (sid + 1) * size));
      expect(part(mixed).equals(part(file))).toBe(true);
    }
  }
  expect(Buffer.from(file).equals(Buffer.from(voiceFile()))).toBe(true); // the original is not touched
  expect(blended(file.subarray(0, VOICE_BYTES - 1))).toBeNull();
  new DataView(file.buffer).setBigInt64(8, 51n, true);
  expect(blended(file)).toBeNull();
});

test("the mixed voices are there only while the addon loads them, also when it fails", async () => {
  const folder = await mkdtemp(join(tmpdir(), "cm-voice-test-"));
  try {
    const path = join(folder, "voice.bin");
    await Bun.write(path, voiceFile());
    let given = "";
    const mode = await withBlended(path, (voices) => {
      given = voices;
      return statSync(voices).mode & 0o777;
    });
    expect([mode, given !== path, existsSync(dirname(given))]).toEqual([0o600, true, false]);
    const failed = withBlended(path, (voices) => {
      given = voices;
      throw new TypeError("no load");
    });
    await expect(failed).rejects.toThrow("no load");
    expect([given !== path, existsSync(dirname(given))]).toEqual([true, false]);
    expect(Buffer.from(await Bun.file(path).bytes()).equals(Buffer.from(voiceFile()))).toBe(true);
    await Bun.write(path, "not voices");
    expect(await withBlended(path, (voices) => voices)).toBe(path);
    const missing = join(folder, "missing.bin");
    expect(await withBlended(missing, (voices) => voices)).toBe(missing);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
