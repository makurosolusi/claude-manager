// Live words of this computer with a stand-in model: how events become words, the session beside a recording, the thread, and
// what `GET /v1/realtime` answers.
import { afterEach, expect, test } from "bun:test";
import { createRecognizer, LANGUAGES_SENTENCE, type AsrDeps } from "../src/speech/local/local.asr.ts";
import { threadRecognizer } from "../src/speech/local/local.asr.thread.ts";
import { createDownsampler } from "../src/speech/local/local.realtime.ts";
import { startSpeechServer, type SpeechServer } from "../src/speech/local/local.server.ts";
import { createLiveText } from "../src/speech/local/local.tinyasr.ts";
import type { LiveListening, Recognizer } from "../src/speech/local/local.types.ts";

const RATE = 16_000;
const sound = (seconds: number, value = 0.3) => new Float32Array(seconds * RATE).fill(value);
const w = (text: string) => ({ text });
const until = async (ok: () => boolean, what: string) => {
  for (let i = 0; i < 400 && !ok(); i++) await Bun.sleep(5);
  if (!ok()) throw new Error(`never happened: ${what}`);
};
const why = (work: Promise<unknown>) => work.then(() => "it did not fail", (err: Error) => err.message);

test("committed words stay, the partial after them is replaced, and no word is there twice", () => {
  const t = createLiveText();
  expect(t.take([{ type: "partial", open: [w("cek")], tail: [w("serfer")] }])).toBe("cek serfer");
  expect(t.take([{ type: "partial", open: [w("cek"), w("server")], tail: [] }])).toBe("cek server");
  expect(t.take([{ type: "eou" }, { type: "something new", words: [w("no")] }])).toBeNull();
  expect(t.take([{ type: "commit", words: [w("Cek"), w("server")] }])).toBe("Cek server");
  expect(t.take([{ type: "commit", words: [{ text: ".", join: true } as never] }, { type: "partial", open: [], tail: [w("lalu...")] }])).toBe("Cek server. lalu...");
  expect(t.final()).toBe("Cek server."); // a partial is never final
  expect(t.take([{ type: "replace", words: [w("Cek"), w("servernya.")] }])).toBe("Cek servernya.");
  expect(t.final()).toBe("Cek servernya.");
  expect(createLiveText().take([])).toBeNull();
});

/** A model that says how many seconds it heard in this turn; a sound of -1 breaks it. */
function standIn(deps: Partial<AsrDeps> = {}) {
  const seen = { loads: 0, fetched: 0, events: [] as string[], open: 0, freed: 0, steps: [] as number[] };
  const run = (kind: string) => {
    let seconds = 0;
    seen.open++;
    return {
      push(s: Float32Array) {
        if (s[0] === -1) throw new RangeError("secret words");
        seconds += s.length / RATE;
        seen.events.push(kind);
        seen.steps.push(s.length / RATE);
        return s[0] ? `${seconds} s` : null;
      },
      finish: () => `${kind} ${seconds}`,
      free: () => { seen.open--; seen.freed++; },
    };
  };
  const recognizer = createRecognizer({
    readyFiles: (set) => ({ set }),
    ensureFiles: async (set) => (seen.fetched++, { set }),
    decode: async (bytes) => sound(bytes[0]!),
    load: async () => (seen.loads++, { start: () => run("file") as never, live: (language) => run(`live ${language}`) }),
    ...deps,
  });
  return { recognizer, seen };
}

test("two turns have two texts, each with its own words", async () => {
  const { recognizer, seen } = standIn();
  const words: string[] = [];
  const live = await recognizer.live({ language: "id" }, (t) => words.push(t));
  await live.push(sound(1));
  await live.push(sound(1, 0)); // changed nothing
  expect(await live.commit()).toBe("live id 2");
  await live.push(sound(0.5));
  expect(await live.commit()).toBe("live id 0.5");
  expect(await live.commit()).toBe(""); // nothing said
  expect(words).toEqual(["1 s", "0.5 s"]);
  live.close();
  live.close();
  expect([seen.open, seen.freed]).toEqual([0, 2]);
  expect(await why(live.push(sound(1)))).toBe("the live session is closed");
});

test("live words come between the parts of a recording, which gets at least every second step", async () => {
  const { recognizer, seen } = standIn();
  const written = recognizer.transcribe({ bytes: Uint8Array.of(60), language: "id" }, new AbortController().signal);
  const live = await recognizer.live({ language: "id" }, () => {});
  for (let i = 0; i < 20; i++) await live.push(sound(0.25));
  expect(await live.commit()).toBe("live id 5");
  expect(seen.events.filter((e) => e === "file").length).toBeLessThan(60); // the live text was final first
  expect(await written).toBe("file 60");
  expect(seen.events.join().includes("live id,live id")).toBe(false);
  expect(seen.loads).toBe(1);
  live.close();
});

test("sound that waited is read together, a second at a time, in order", async () => {
  const { recognizer, seen } = standIn();
  const live = await recognizer.live({}, () => {});
  const all = [...Array.from({ length: 6 }, () => live.push(sound(0.25))), live.push(sound(2))];
  expect(await live.commit()).toBe("live id 3.5");
  await Promise.all(all);
  expect(seen.steps).toEqual([1, 0.5, 2]);
  live.close();
});

test("the model stays while a session is open and rests after it; files that are not here are never fetched", async () => {
  const { recognizer, seen } = standIn({ freeAfterMs: 30 });
  const live = await recognizer.live({}, () => {});
  await Bun.sleep(80);
  await recognizer.transcribe({ bytes: Uint8Array.of(1) }, new AbortController().signal);
  await Bun.sleep(80);
  await live.push(sound(1));
  expect(seen.loads).toBe(1);
  live.close();
  await Bun.sleep(80);
  (await recognizer.live({}, () => {})).close();
  expect(seen.loads).toBe(2);

  const without = standIn({ readyFiles: () => null });
  expect(await why(without.recognizer.live({}, () => {}))).toContain("not here yet");
  expect(await why(without.recognizer.live({ language: "fr" }, () => {}))).toBe(LANGUAGES_SENTENCE);
  expect([without.seen.fetched, without.seen.loads]).toEqual([0, 0]);
});

test("a warmed model is loaded once however often it is asked for, also beside a recording and a session, and rests like after one", async () => {
  const { recognizer, seen } = standIn({ freeAfterMs: 60 });
  await Promise.all([recognizer.warm({ language: "id" }), recognizer.warm({ language: "ms" }), recognizer.transcribe({ bytes: Uint8Array.of(2) }, new AbortController().signal)]);
  const live = await recognizer.live({ language: "id" }, () => {});
  await live.push(sound(1));
  await recognizer.warm({ language: "id" });
  await Bun.sleep(120); // longer than the rest: warming does not end the session's model
  await live.push(sound(1));
  expect(await live.commit()).toBe("live id 2");
  expect(seen.loads).toBe(1);
  live.close();
  await Bun.sleep(120);
  await recognizer.warm({ language: "id" });
  expect(seen.loads).toBe(2); // it was freed
  await Bun.sleep(120);
  await recognizer.warm({ language: "id" });
  expect(seen.loads).toBe(3); // warming alone does not keep it for good
});

test("warming fetches nothing, and a model that would not load is tried anew", async () => {
  const without = standIn({ readyFiles: () => null });
  await expect(without.recognizer.warm({ language: "id" })).rejects.toMatchObject({ status: 503 });
  await expect(without.recognizer.warm({ language: "fr" })).rejects.toMatchObject({ status: 400 });
  expect([without.seen.fetched, without.seen.loads]).toEqual([0, 0]);

  let tries = 0;
  const bad = standIn({ repair: async () => null, load: async () => { throw new Error(`try ${++tries}`); } });
  expect(await why(bad.recognizer.warm({ language: "id" }))).toBe("try 1");
  expect(await why(bad.recognizer.warm({ language: "id" }))).toBe("try 2");
});

test("a model that breaks ends every session on it and is loaded anew for the next", async () => {
  const { recognizer, seen } = standIn();
  const a = await recognizer.live({}, () => {});
  const b = await recognizer.live({}, () => {});
  await b.push(sound(1));
  expect(await why(a.push(sound(1, -1)))).toBe("secret words");
  expect(await why(b.push(sound(1)))).toBe("the listening model failed");
  a.close();
  b.close();
  expect(seen.freed).toBe(0); // nothing in the broken module is called again
  const c = await recognizer.live({}, () => {});
  await c.push(sound(1));
  expect(await c.commit()).toBe("live id 1");
  expect(seen.loads).toBe(2);
  c.close();
});

/** A thread whose session repeats the first sample, fails with 2, dies with 3, and says how many sessions are open. */
function thread() {
  const code = `
    import { serveThread } from ${JSON.stringify(import.meta.resolve("../src/speech/local/local.asr.thread.ts"))};
    import { EngineError } from ${JSON.stringify(import.meta.resolve("../src/speech/local/local.types.ts"))};
    let open = 0;
    serveThread({
      close() {},
      transcribe: async () => String(open),
      warm: async ({ language }) => { if (language === "no") throw new EngineError(503, "Not here."); open += 10; },
      async live({ language }, onWords) {
        if (language === "no") throw new EngineError(503, "Not here.");
        open++;
        let heard = "";
        return {
          async push(s) {
            if (s[0] === 2) throw new TypeError("secret words");
            if (s[0] === 3) process.exit(1);
            onWords((heard += language + s[0]));
          },
          commit: async () => { const all = heard; heard = ""; return all; },
          close() { open--; },
        };
      },
    });`;
  const url = URL.createObjectURL(new Blob([code], { type: "application/typescript" }));
  const recognizer = threadRecognizer(() => new Worker(url));
  const open = () => recognizer.transcribe({ bytes: new Uint8Array(1) }, new AbortController().signal);
  return { recognizer, open, [Symbol.dispose]: () => (recognizer.close(), URL.revokeObjectURL(url)) };
}

test("through the thread: words and texts of two sessions, and a closed one is gone there too", async () => {
  using t = thread();
  const words: string[] = [];
  const a = await t.recognizer.live({ language: "a" }, (x) => words.push(x));
  const b = await t.recognizer.live({ language: "b" }, (x) => words.push(x));
  await Promise.all([a.push(sound(1, 1)), a.push(sound(1, 0)), b.push(sound(1, 1))]);
  expect(await Promise.all([a.commit(), b.commit()])).toEqual(["a1a0", "b1"]);
  expect(words.sort()).toEqual(["a1", "a1a0", "b1"]);
  expect(await t.open()).toBe("2");
  a.close();
  expect(await t.open()).toBe("1");
  expect(await why(a.push(sound(1)))).toBe("Error");
  expect(await why(t.recognizer.live({ language: "no" }, () => {}))).toBe("Not here.");
  expect(await why(b.push(sound(1, 2)))).toBe("TypeError"); // never its words
  b.close();
});

test("through the thread: warming is done there, and a refusal keeps its sentence", async () => {
  using t = thread();
  await t.recognizer.warm({ language: "a" });
  expect(await t.open()).toBe("10");
  const refused = await t.recognizer.warm({ language: "no" }).catch((err: unknown) => err); // `rejects` would wait without letting the thread's answer in
  expect(refused).toMatchObject({ status: 503, message: "Not here." });
});

test("a thread that dies ends its sessions, also for what is asked later, and the next session has a new thread", async () => {
  using t = thread();
  const a = await t.recognizer.live({ language: "a" }, () => {});
  const stopped = "Listening on this computer stopped unexpectedly; try again.";
  expect(await why(a.push(sound(1, 3)))).toBe(stopped);
  expect(await why(a.commit())).toBe(stopped);
  a.close();
  const b = await t.recognizer.live({ language: "b" }, () => {});
  await b.push(sound(1, 1));
  expect(await b.commit()).toBe("b1");
  b.close();
});

test("24 kHz becomes 16 kHz without a seam, however it is cut", () => {
  const pcm = Buffer.alloc(24_000 * 2);
  for (let i = 0; i < 24_000; i++) pcm.writeInt16LE(Math.round(16_000 * Math.sin((2 * Math.PI * 440 * i) / 24_000)), i * 2);
  const whole = createDownsampler()(pcm);
  expect(whole.length).toBe(RATE);
  for (let i = 0; i < RATE; i += 97) expect(whole[i]!).toBeCloseTo((16_000 / 32_768) * Math.sin((2 * Math.PI * 440 * (i * 1.5 + 0.25)) / 24_000), 1);
  const part = createDownsampler();
  const cut: number[] = [];
  for (let at = 0; at < pcm.length; at += 1_678) cut.push(...part(pcm.subarray(at, at + 1_678)));
  expect(cut).toEqual([...whole]);
});

const TOKEN = "right-token";
const servers: SpeechServer[] = [];
const sockets: WebSocket[] = [];
afterEach(async () => {
  for (const s of sockets.splice(0)) s.close();
  for (const s of servers.splice(0)) await s.stop();
});

type Ev = { type: string; text?: string; transcript?: string; item_id?: string; error?: { code: string; message: string } };
function serve(live: Recognizer["live"]) {
  const server = startSpeechServer({ recognizer: { live, transcribe: async () => "", warm: async () => {}, close() {} }, token: TOKEN, version: "1" });
  servers.push(server);
  const connect = (headers: Record<string, string> = { authorization: `Bearer ${TOKEN}` }) => {
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/v1/realtime?intent=transcription`, { headers } as unknown as string[]);
    sockets.push(ws);
    const c = { ws, got: [] as Ev[], closed: false, send: (m: object) => ws.send(JSON.stringify(m)), codes: () => c.got.flatMap((e) => e.error?.code ?? []) };
    ws.onmessage = (m) => void c.got.push(JSON.parse(String(m.data)) as Ev);
    ws.onclose = () => { c.closed = true; };
    return c;
  };
  return { server, connect };
}
const append = (seconds: number) => ({ type: "input_audio_buffer.append", audio: Buffer.alloc(seconds * 48_000, 1).toString("base64") });
const COMMIT = { type: "input_audio_buffer.commit" };
const update = (language = "id") => ({ type: "session.update", session: { type: "transcription", audio: { input: { transcription: { model: "m", language } } } } });

/** Sessions that count the seconds they heard. */
function counting(over: Partial<LiveListening> = {}) {
  const seen = { asked: [] as object[], closed: 0 };
  const live: Recognizer["live"] = async (o, onWords) => {
    seen.asked.push(o);
    let n = 0;
    return {
      push: async (s) => onWords(`${(n += s.length / RATE)} s`),
      commit: async () => { const all = `${n} in all`; n = 0; return all; },
      close: () => void seen.closed++,
      ...over,
    };
  };
  return { live, seen };
}

test("the protocol: words so far, a committed turn, its text, and a second turn of its own", async () => {
  const { live, seen } = counting();
  const c = serve(live).connect();
  await until(() => c.got.length === 1, "session.created");
  c.send(update());
  await until(() => c.got.length === 2, "session.updated");
  for (const m of [append(1), append(2), COMMIT, append(0.5), COMMIT]) c.send(m);
  await until(() => c.got.filter((e) => e.transcript !== undefined).length === 2, "two texts");
  expect(c.got.map((e) => e.type.replace("conversation.item.input_audio_transcription.", "") + (e.item_id ?? "") + (e.text ?? "") + (e.transcript ?? ""))).toEqual([
    "session.created", "session.updated", "claude-manager.words1 s", "claude-manager.words3 s", "input_audio_buffer.committeditem_1", "completeditem_13 in all",
    "claude-manager.words0.5 s", "input_audio_buffer.committeditem_2", "completeditem_20.5 in all",
  ]);
  expect(seen.asked).toEqual([{ language: "id", prompt: undefined }]);
  c.ws.close();
  await until(() => seen.closed === 1, "the session is freed");
});

test("what is wrong has a defined answer and the connection goes on", async () => {
  const c = serve(counting().live).connect();
  await until(() => c.got.length === 1, "session.created");
  c.send(append(1));
  c.send(COMMIT);
  c.send(update());
  await until(() => c.got.some((e) => e.type === "session.updated"), "session.updated");
  c.ws.send("{");
  c.ws.send("null");
  c.send({ type: "response.create" });
  c.send(update());
  c.send(COMMIT);
  for (const audio of [Buffer.alloc(3).toString("base64"), "not base64!", 5]) c.send({ type: "input_audio_buffer.append", audio });
  c.send({ type: "input_audio_buffer.append", audio: "" });
  c.send(append(2));
  c.send(COMMIT);
  await until(() => c.got.some((e) => e.transcript === "2 in all"), "the text");
  expect(c.codes()).toEqual(["session_not_ready", "session_not_ready", "invalid_json", "unknown_event", "unknown_event", "session_exists", "input_audio_buffer_commit_empty", "invalid_audio", "invalid_audio", "invalid_audio"]);
});

test("no token, a wrong one, a web page, and a plain request get no session", async () => {
  const { live, seen } = counting();
  const { server, connect } = serve(live);
  const strangers = [connect({}), connect({ authorization: "Bearer x" }), connect({ authorization: `Bearer ${TOKEN}`, origin: "https://example.com" })];
  await until(() => strangers.every((s) => s.closed), "all refused");
  expect(strangers.flatMap((s) => s.got)).toEqual([]);
  const status = async (headers: Record<string, string>) => (await fetch(`http://127.0.0.1:${server.port}/v1/realtime`, { headers })).status;
  expect([await status({}), await status({ authorization: `Bearer ${TOKEN}`, origin: "http://127.0.0.1" }), await status({ authorization: `Bearer ${TOKEN}` })]).toEqual([401, 403, 426]);
  expect(seen.asked).toEqual([]);
});

test("more than 10 s of unread sound ends the session; sound that is read does not count", async () => {
  const quick = counting();
  const a = serve(quick.live).connect();
  await until(() => a.got.length === 1, "created");
  a.send(update());
  await until(() => a.got.length === 2, "updated");
  for (let i = 0; i < 15; i++) a.send(append(1));
  await until(() => a.got.at(-1)?.text === "15 s", "all read");

  const stuck = counting({ push: () => new Promise(() => {}) });
  const b = serve(stuck.live).connect();
  await until(() => b.got.length === 1, "created");
  b.send(update());
  await until(() => b.got.length === 2, "updated");
  for (let i = 0; i < 10; i++) b.send(append(1));
  await Bun.sleep(30);
  expect(b.closed).toBe(false);
  b.send(append(0.1));
  await until(() => b.closed, "given up");
  expect([b.codes(), stuck.seen.closed]).toEqual([["too_slow"], 1]);
});

test("a caller who leaves while the model loads leaves no session, and a failure never tells the words", async () => {
  const loading = Promise.withResolvers<void>();
  const slow = counting();
  const { server, connect } = serve(async (o, on) => (await loading.promise, slow.live(o, on)));
  const c = connect();
  await until(() => c.got.length === 1, "created");
  c.send(update());
  await Bun.sleep(20);
  c.ws.close();
  await until(() => !server.busy(), "he left");
  loading.resolve();
  await until(() => slow.seen.closed === 1, "freed after loading");

  const bad = serve(counting({ commit: async () => Promise.reject(new TypeError("secret words")) }).live).connect();
  await until(() => bad.got.length === 1, "created");
  bad.send(update());
  await until(() => bad.got.length === 2, "updated");
  bad.send(append(1));
  bad.send(COMMIT);
  await until(() => bad.closed, "ended");
  expect(bad.got.at(-1)!.error).toEqual({ type: "invalid_request_error", code: "failed", message: "This could not be written down (TypeError)." } as never);
});
