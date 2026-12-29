import { expect, test } from "bun:test";
import { createSpeaker, SPEAK_LANGUAGES, VOICES, type TtsDeps, type Voice } from "../src/speech/local/local.tts.ts";
import { EngineError } from "../src/speech/local/local.types.ts";

// The voice is made up: the addon is never loaded and nothing is fetched.

const SECRET = "rahasia sekali";

interface Said {
  text: string;
  sid: number;
  speed: number;
  lang: string;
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
  const { speaker, seen } = setup();
  const res = await speaker.speak(ask({ model: "m", input: "Sudah selesai.", voice: "F3", lang: "id", response_format: "mp3" }));
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("audio/wav");
  const wav = new Uint8Array(await res.arrayBuffer());
  expect(new TextDecoder().decode(wav.subarray(0, 4))).toBe("RIFF");
  expect(new DataView(wav.buffer).getUint32(24, true)).toBe(44_100);
  expect([...new Int16Array(wav.buffer, 44)]).toEqual([16384, -16383]);
  expect(seen.said).toEqual([{ text: "Sudah selesai.", sid: 2, speed: 1.05, lang: "id" }]);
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
    [0, 1.05, "id"],
    [0, 1.05, "id"],
    [0, 1.05, "id"],
    [2, 1.05, "id"],
    [9, 0.7, "id"],
    [0, 1.5, "id"],
    [0, 1.2, "en"],
    [0, 1.05, "id"],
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

test("long sentences are said one by one, and nothing is put between them", async () => {
  const { speaker, seen } = setup({ sound: (text) => new Float32Array(text.startsWith("Satu") ? 10 : text.startsWith("Dua") ? 20 : 30).fill(1) });
  const res = await speaker.speak(ask({ input: THREE.join(" ") }));
  const samples = new Int16Array(await res.arrayBuffer(), 44);
  expect(THREE.map((s) => s.length)).toEqual([100, 100, 100]);
  expect(seen.said.map((s) => s.text)).toEqual(THREE);
  expect(samples.length).toBe(60);
  expect(samples.every((s) => s > 0)).toBe(true);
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

test("the silence around the words is cut: 60 ms before, 260 ms after a sentence, 90 ms else", async () => {
  for (const [text, tail] of [["Halo.", 0.26], ['Dia bilang "halo!"', 0.26], ["Catatan:", 0.26], ["Halo, saya", 0.09]] as const) {
    const samples = await spoken(text, () => padded(0.5, 0.7));
    const [before, after] = around(samples);
    expect(Math.abs(before - 0.06)).toBeLessThan(0.01);
    expect(Math.abs(after - tail)).toBeLessThan(0.01);
  }
});

test("shorter silence is kept as it is, and only silence is left unchanged", async () => {
  expect((await spoken("Halo.", () => padded(0.02, 0.03))).length).toBe(at(0.02) + at(0.3) + at(0.03));
  expect((await spoken("Halo.", () => new Float32Array(1_000))).length).toBe(1_000);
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
  expect(samples.length).toBe(3 * (at(0.06) + at(0.3) + at(0.26)));
});

test("warm loads the voice once, also when asked twice at once, and says why it could not", async () => {
  const { speaker, seen } = setup();
  await Promise.all([speaker.warm(), speaker.warm()]);
  await speaker.speak(ask({ input: "Halo." }));
  expect([seen.files, seen.loads, seen.said.length]).toEqual([1, 1, 1]);
  const broken = setup({ load: async () => Promise.reject(new TypeError("inside")) });
  expect((await failure(broken.speaker.warm())).status).toBe(500);
});

test("short sentences and marks are joined, and a long one stays whole", async () => {
  const { speaker, seen } = setup();
  const said = async (input: string) => {
    seen.said.length = 0;
    await speaker.speak(ask({ input }));
    return seen.said.map((s) => s.text);
  };
  expect(await said("Sudah selesai. Saya lanjut.")).toEqual(["Sudah selesai. Saya lanjut."]);
  expect(await said("a".repeat(5000))).toEqual(["a".repeat(5000)]);
  expect(await said(`...\n${THREE[0]}\n!!!\n${THREE[1]} ?!`)).toEqual([`...\n${THREE[0]}\n!!!`, `${THREE[1]} ?!`]);
  expect(await said(`${THREE[0]}\n2026.`)).toEqual([`${THREE[0]}\n2026.`]);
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
