import { afterEach, expect, test } from "bun:test";
import { startSpeechServer, type SpeechServer } from "../src/speech/local/local.server.ts";
import { EngineError, type Recognizer, type VoicePrinter } from "../src/speech/local/local.types.ts";
import { createVoicePrinter, type PrintModel, type VoicePrinterDeps } from "../src/speech/local/local.voice.ts";
import { wavOf } from "../src/speech/local/local.wav.ts";
import { useTempHome } from "./test.home.ts";

// The model is made up: the addon is never loaded and nothing is fetched.

useTempHome();
const RATE = 16_000;
const NUMBERS = Array.from({ length: 256 }, (_, i) => i / 256);
const open: SpeechServer[] = [];
afterEach(async () => {
  for (const s of open.splice(0)) await s.stop();
});

const tone = (seconds: number, loud = 0.5) => Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => loud * Math.sin(i / 3));
const quiet = (seconds: number) => new Float32Array(Math.round(seconds * RATE));
function clip(...parts: Float32Array[]): Uint8Array<ArrayBuffer> {
  const whole = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  parts.reduce((at, p) => (whole.set(p, at), at + p.length), 0);
  return wavOf(whole, RATE);
}

function setup(o: Partial<VoicePrinterDeps> & { print?: PrintModel["print"] } = {}) {
  const seen = { files: 0, loads: 0, closed: 0, lengths: [] as number[] };
  const printer = createVoicePrinter({
    files: async (signal) => (seen.files++, o.files ? o.files(signal) : {}),
    load: async () => {
      seen.loads++;
      return { print: (s) => (seen.lengths.push(s.length), o.print ? o.print(s) : NUMBERS), close: () => void seen.closed++ };
    },
    repair: o.repair ?? (async () => null),
    ...(o.freeAfterMs === undefined ? {} : { freeAfterMs: o.freeAfterMs }),
  });
  return { printer, seen };
}
const hear = (printer: VoicePrinter, bytes: Uint8Array, signal = new AbortController().signal) => printer.print(bytes, "audio/wav", signal);
const failure = async (work: Promise<unknown>) => {
  const err = await work.then(() => null, (e) => e);
  expect(err).toBeInstanceOf(EngineError);
  return err as EngineError;
};

test("two seconds of speech give the model's numbers, and the silence around is left out", async () => {
  const { printer, seen } = setup();
  expect(await hear(printer, clip(quiet(1), tone(2), quiet(1)))).toEqual({ print: NUMBERS, seconds: 2 });
  expect(seen.lengths).toEqual([2 * RATE]);
});

test("a gap of 0.3 s stays, a longer one and faint noise go, and only the first 5 s are used", async () => {
  const { printer, seen } = setup();
  expect((await hear(printer, clip(tone(1), quiet(0.3), tone(1)))).seconds).toBe(2.3);
  expect((await hear(printer, clip(tone(1), quiet(0.32), tone(1), tone(1, 0.01)))).seconds).toBe(2);
  expect((await hear(printer, clip(tone(60)))).seconds).toBe(5);
  expect((await hear(printer, clip(tone(3), quiet(2), tone(30)))).seconds).toBe(5);
  expect(seen.lengths.slice(2)).toEqual([5 * RATE, 5 * RATE]);
});

test("silence or less than 0.3 s of speech gives no numbers and loads no model", async () => {
  const { printer, seen } = setup();
  expect(await hear(printer, clip(quiet(2)))).toEqual({ print: [], seconds: 0 });
  expect(await hear(printer, clip(quiet(1), tone(0.28), quiet(1)))).toEqual({ print: [], seconds: 0.28 });
  expect([seen.files, seen.loads]).toEqual([0, 0]);
});

test("sound that can't be read is a 415 that names nothing of it", async () => {
  const { printer, seen } = setup();
  const err = await failure(hear(printer, new TextEncoder().encode("RIFFxxxxWAVEjunk")));
  expect([err.status, seen.loads]).toEqual([415, 0]);
  expect(err.message).toBe("This recording can't be read here.");
});

test("the model is kept between recordings and leaves the memory after the rest", async () => {
  const { printer, seen } = setup({ freeAfterMs: 20 });
  await hear(printer, clip(tone(1)));
  await hear(printer, clip(tone(1)));
  expect([seen.loads, seen.closed]).toEqual([1, 0]);
  await Bun.sleep(60);
  expect(seen.closed).toBe(1);
  await hear(printer, clip(tone(1)));
  expect(seen.loads).toBe(2);
});

test("a model that throws or gives no numbers is dropped and loaded anew next time", async () => {
  let fail: "throw" | "nan" | null = "throw";
  const { printer, seen } = setup({
    print: () => {
      if (fail === "throw") throw new TypeError("inside");
      return fail === "nan" ? [Number.NaN] : NUMBERS;
    },
  });
  expect((await failure(hear(printer, clip(tone(1))))).message).toBe("The voice check on this computer could not compare this (TypeError).");
  fail = "nan";
  expect((await failure(hear(printer, clip(tone(1))))).status).toBe(500);
  fail = null;
  expect((await hear(printer, clip(tone(1)))).print).toEqual(NUMBERS);
  expect([seen.loads, seen.closed]).toEqual([3, 2]);
});

test("a caller who hangs up leaves the line, and the next one is served", async () => {
  const files = Promise.withResolvers<Record<string, string>>();
  const { printer } = setup({ files: () => files.promise });
  const gone = new AbortController();
  const first = hear(printer, clip(tone(1)), gone.signal).then(() => "served", (e: Error) => e.name);
  const second = hear(printer, clip(tone(1)));
  await Bun.sleep(5);
  gone.abort();
  expect(await first).toBe("AbortError");
  files.resolve({});
  expect((await second).print).toEqual(NUMBERS);
});

test("the engine's route takes the raw recording, only when one is sent", async () => {
  const types: (string | undefined)[] = [];
  const serve = (printer?: VoicePrinter) => {
    const server = startSpeechServer({ recognizer: {} as Recognizer, printer, token: "t", version: "1" });
    open.push(server);
    return async (body?: Uint8Array<ArrayBuffer>) => {
      const res = await fetch(`http://127.0.0.1:${server.port}/v1/voice`, { method: "POST", body, headers: { authorization: "Bearer t", "content-type": "audio/wav" } });
      return [res.status, await res.json()];
    };
  };
  const { printer } = setup();
  const send = serve({ print: (b, mime, s) => (types.push(mime), printer.print(b, mime, s)), close() {} });
  expect(await send(clip(tone(2)))).toEqual([200, { print: NUMBERS, seconds: 2 }]);
  expect((await send())[0]).toBe(400);
  expect(types).toEqual(["audio/wav"]);
  expect((await serve()(clip(tone(1))))[0]).toBe(501);
  const broken = serve({ print: async () => Promise.reject(new RangeError("0.123")), close() {} });
  expect(await broken(clip(tone(1)))).toEqual([500, { error: { message: "The voice could not be compared (RangeError)." } }]);
});
