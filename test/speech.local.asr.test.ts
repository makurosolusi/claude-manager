// The recogniser around a stand-in model: languages, the line, hanging up, freeing, missing files, and its thread.
import { expect, spyOn, test } from "bun:test";
import { createRecognizer, LANGUAGES_SENTENCE, type AsrDeps } from "../src/speech/local/local.asr.ts";
import { threadRecognizer } from "../src/speech/local/local.asr.thread.ts";
import { UnreadableSound } from "../src/speech/local/local.decode.ts";
import type { LocalSet } from "../src/speech/local/local.pins.ts";
import type { Clip } from "../src/speech/local/local.types.ts";

const RATE = 16_000;
const never = new AbortController().signal;
const tone = (seconds: number, loud = 0.3) => Float32Array.from({ length: seconds * RATE }, (_, i) => loud * Math.sin(i / 5));
/** The stand-in decoder makes as many seconds of sound as the clip's first byte says; the second byte 0 means silence. */
const clip = (seconds = 1, o: Partial<Clip> = {}, loud = 1): Clip => ({ bytes: Uint8Array.of(seconds, loud), ...o });

function standIn(deps: Partial<AsrDeps> = {}, say: (set: string, language: string) => string = (set, language) => `${set} ${language}`) {
  const seen = { loads: [] as string[], contexts: [] as string[], parts: 0, freed: 0, events: [] as string[], onPart: (_: number): void => {} };
  const recognizer = createRecognizer({
    readyFiles: (set) => ({ set }),
    ensureFiles: async (set) => ({ set }),
    decode: async (bytes) => tone(bytes[0]!, bytes[1] ? 0.3 : 0),
    load: async (files) => {
      seen.loads.push(files.set!);
      return {
        start(language, context) {
          seen.contexts.push(context);
          seen.events.push(`start ${language}`);
          return {
            push: () => seen.onPart(++seen.parts),
            finish: () => (seen.events.push(`finish ${language}`), say(files.set!, language)),
            free: () => void seen.freed++,
          };
        },
        live: () => { throw new Error("not asked for here"); },
      };
    },
    ...deps,
  });
  return { recognizer, seen, ask: (c: Clip, signal: AbortSignal = never) => recognizer.transcribe(c, signal) };
}

const failure = async (work: Promise<unknown>) => {
  try {
    await work;
  } catch (err) {
    const { status, message } = err as Error & { status?: number };
    return { status, message };
  }
  throw new Error("it did not fail");
};

test("a language picks its model; none means Indonesian, an unknown one is refused with the names", async () => {
  const { ask } = standIn();
  const said: string[] = [];
  for (const language of [undefined, "", "id", "ms", "en", "en-US", "es", "it", "PT"]) said.push(await ask(clip(1, { language })));
  expect(said).toEqual(["listen id", "listen id", "listen id", "listen ms", "listen-en en", "listen-en en", "listen-en es", "listen-en it", "listen-en pt"]);
  for (const language of ["de", "constructor"]) expect(await failure(ask(clip(1, { language })))).toEqual({ status: 400, message: LANGUAGES_SENTENCE });
});

test("a model that is not what was fetched never reaches the engine: the fetched-anew files do", async () => {
  const fixed = standIn({ repair: async (_, only) => (only ? { set: "fetched anew" } : null) });
  await fixed.ask(clip());
  expect(fixed.seen.loads).toEqual(["fetched anew"]);
  const still = standIn({ repair: async () => Promise.reject(new Error("wrong again")) });
  expect((await failure(still.ask(clip()))).message).toBe("wrong again");
  expect(still.seen.loads).toEqual([]);
});

test("a model that would not load is loaded from the files fetched anew", async () => {
  const loads: string[] = [];
  const { ask } = standIn({
    repair: async (_, only) => (only ? null : { set: "new" }),
    load: async (files) => {
      loads.push(files.set!);
      if (files.set !== "new") throw new Error("broken file");
      return { start: () => ({ push: () => {}, finish: () => "halo", free: () => {} }), live: () => { throw new Error("not asked for here"); } };
    },
  });
  expect(await ask(clip())).toBe("halo");
  expect(loads).toEqual(["listen", "new"]);
});

test("the first 60 words of a prompt are the context", async () => {
  const { ask, seen } = standIn();
  await ask(clip(1, { prompt: Array.from({ length: 200 }, (_, i) => `w${i}`).join("  ") }));
  await ask(clip());
  expect(seen.contexts).toEqual([Array.from({ length: 60 }, (_, i) => `w${i}`).join(" "), ""]);
});

test("empty, unreadable and too long recordings are refused; silence is no words", async () => {
  const { ask } = standIn({}, () => "");
  expect((await failure(ask({ bytes: new Uint8Array() }))).status).toBe(400);
  expect(await ask(clip(2, {}, 0))).toBe("");
  const unreadable = standIn({ decode: async () => Promise.reject(new UnreadableSound("it is no sound")) });
  expect(await failure(unreadable.ask(clip()))).toEqual({ status: 415, message: "This recording can't be read here: it is no sound." });
  const long = standIn({ decode: async () => new Float32Array(2 * 3600 * RATE + 1) });
  expect((await failure(long.ask(clip()))).status).toBe(413);
  expect(long.seen.loads).toEqual([]);
});

test("speech the Indonesian model has no words for is tried in English, but only when that model is here", async () => {
  const onlyEnglish = (set: string) => (set === "listen-en" ? "hello" : "");
  const both = standIn({}, onlyEnglish);
  expect(await both.ask(clip())).toBe("hello");
  expect(await both.ask(clip(1, {}, 0))).toBe(""); // silence is not tried again
  expect(both.seen.events).toEqual(["start id", "finish id", "start en", "finish en", "start id", "finish id"]);
  const fetched: string[] = [];
  const one = standIn({ readyFiles: (set) => (set === "listen" ? { set } : null), ensureFiles: async (set) => (fetched.push(set), { set }) }, onlyEnglish);
  expect(await one.ask(clip())).toBe("");
  expect(fetched).toEqual([]);
});

test("one clip at a time, in order; who hangs up leaves the line, and a running clip stops at the next part", async () => {
  const { ask, seen } = standIn();
  const running = new AbortController();
  const waiting = new AbortController();
  seen.onPart = (n) => {
    if (n === 3) waiting.abort();
    if (n === 20) running.abort();
  };
  const first = failure(ask(clip(200), running.signal));
  const second = failure(ask(clip(1, { language: "ms" }), waiting.signal)).then((f) => ({ ...f, events: [...seen.events] }));
  const third = ask(clip(1, { language: "en" }));
  const left = await second;
  expect(left.message).toContain("abort");
  expect(left.events).toEqual(["start id"]); // told at once, while the first one still ran; nobody overtook it
  expect((await first).message).toContain("abort");
  expect(await third).toBe("listen-en en");
  expect(seen.events).toEqual(["start id", "start en", "finish en"]);
  expect(seen.parts).toBe(21); // 20 of the first one's 200, and the third one's only part
  expect(seen.freed).toBe(2);
});

test("unless told when, no model is ever put away: no timer waits to free it", async () => {
  const { ask, recognizer, seen } = standIn();
  const timer = spyOn(globalThis, "setTimeout");
  try {
    await ask(clip());
    await recognizer.warm({});
    await ask(clip());
    expect(timer.mock.calls.map(([, ms]) => ms ?? 0).filter((ms) => ms > 0)).toEqual([]);
  } finally { timer.mockRestore(); }
  expect(seen.loads).toEqual(["listen"]);
});

test("a model is kept between clips and freed after the rest it is given; one that failed inside is loaded anew", async () => {
  const { ask, seen } = standIn({ freeAfterMs: 40 });
  await ask(clip());
  await ask(clip());
  await ask(clip(1, { language: "en" }));
  expect(seen.loads).toEqual(["listen", "listen-en"]);
  await Bun.sleep(100);
  await ask(clip());
  expect(seen.loads).toEqual(["listen", "listen-en", "listen"]);

  let broken = true;
  const trap = standIn({}, () => {
    if (broken) throw new Error("unreachable");
    return "fine";
  });
  expect((await failure(trap.ask(clip()))).message).toBe("unreachable");
  broken = false;
  expect(await trap.ask(clip())).toBe("fine");
  expect(trap.seen.loads).toEqual(["listen", "listen"]);
});

test("missing files are waited for once for all; a caller who leaves does not end the download", async () => {
  const files = Promise.withResolvers<Record<string, string>>();
  let downloads = 0;
  const { ask } = standIn({ readyFiles: () => null, ensureFiles: () => (downloads++, files.promise) });
  const gone = new AbortController();
  const left = failure(ask(clip(), gone.signal));
  const two = [ask(clip()), ask(clip(1, { language: "ms" }))];
  gone.abort();
  expect((await left).message).toContain("abort");
  files.resolve({ set: "listen" });
  expect(await Promise.all(two)).toEqual(["listen id", "listen ms"]);
  expect(downloads).toBe(1);
});

test("files that take too long, stop arriving or fail are a 503 in a plain sentence", async () => {
  const sentence = "The files for listening on this computer are not here yet; try again in a moment.";
  const missing = (deps: Partial<AsrDeps>) => failure(standIn({ readyFiles: () => null, ...deps }).ask(clip()));
  const pending = new Promise<Record<string, string>>(() => {});
  let ticker: Timer | undefined;
  /** Bytes arrive every 5 ms. */
  const arriving = (_: LocalSet, o: { onProgress?: (done: number, total: number) => void }) => {
    let done = 0;
    ticker = setInterval(() => o.onProgress?.(++done, 1e6), 5);
    return pending;
  };
  expect(await missing({ ensureFiles: () => pending, filesStallMs: 40 })).toEqual({ status: 503, message: sentence });
  const began = performance.now();
  try {
    expect(await missing({ ensureFiles: arriving, filesStallMs: 100, filesWaitMs: 300 })).toEqual({ status: 503, message: sentence });
  } finally {
    clearInterval(ticker);
  }
  expect(performance.now() - began).toBeGreaterThanOrEqual(290); // not given up while bytes arrived
  expect(await missing({ ensureFiles: async () => Promise.reject(new Error("The disk is full.")) })).toEqual({ status: 503, message: `${sentence} The disk is full.` });
});

/** A thread whose recogniser says the language, waits for ever with "wait", refuses "no", fails with "bad", dies with "die". */
function threads() {
  const code = `
    import { serveThread } from ${JSON.stringify(import.meta.resolve("../src/speech/local/local.asr.thread.ts"))};
    import { EngineError } from ${JSON.stringify(import.meta.resolve("../src/speech/local/local.types.ts"))};
    let stopped = 0;
    serveThread({
      close() {},
      async transcribe({ language, bytes }, signal) {
        if (language === "wait") return new Promise((_, no) => signal.addEventListener("abort", () => (stopped++, no(signal.reason))));
        if (language === "no") throw new EngineError(400, "Not this one.");
        if (language === "bad") throw new TypeError("secret words");
        if (language === "die") process.exit(1);
        return language + " " + bytes.length + " " + stopped;
      },
    });`;
  const url = URL.createObjectURL(new Blob([code], { type: "application/typescript" }));
  let started = 0;
  const recognizer = threadRecognizer(() => (started++, new Worker(url)));
  const ask = (language: string, signal: AbortSignal = never) => recognizer.transcribe({ bytes: new Uint8Array(3), language }, signal);
  return { recognizer, ask, started: () => started, [Symbol.dispose]: () => (recognizer.close(), URL.revokeObjectURL(url)) };
}

test("the thread answers, keeps the status of a refusal and never the words of a failure", async () => {
  using t = threads();
  expect(t.started()).toBe(0);
  expect(await Promise.all([t.ask("id"), t.ask("ms")])).toEqual(["id 3 0", "ms 3 0"]);
  expect(await failure(t.ask("no"))).toEqual({ status: 400, message: "Not this one." });
  expect(await failure(t.ask("bad"))).toEqual({ status: undefined, message: "TypeError" });
  const gone = new AbortController();
  const waiting = failure(t.ask("wait", gone.signal));
  await t.ask("id");
  gone.abort();
  expect((await waiting).message).toContain("abort");
  expect(await t.ask("id")).toBe("id 3 1"); // the hang-up reached the thread
  expect(t.started()).toBe(1);
});

test("a thread that dies tells everybody who waits, and the next clip starts another", async () => {
  using t = threads();
  const waiting = failure(t.ask("wait"));
  const told = { status: 500, message: "Listening on this computer stopped unexpectedly; try again." };
  expect(await failure(t.ask("die"))).toEqual(told);
  expect(await waiting).toEqual(told);
  expect(await t.ask("id")).toBe("id 3 0");
  expect(t.started()).toBe(2);
});
