// The engine's door: who may come in, what it answers, and when it closes.
import { afterEach, expect, test } from "bun:test";
import { existsSync, statSync } from "node:fs";
import { runEngine, type EngineOptions } from "../src/speech/local/local.engine.ts";
import { startSpeechServer, type SpeechServer } from "../src/speech/local/local.server.ts";
import { enginePath, readRecord, writeRecord } from "../src/speech/local/local.state.ts";
import { EngineError, type Clip, type Recognizer, type Speaker } from "../src/speech/local/local.types.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const TOKEN = "right-token";
const open: SpeechServer[] = [];
afterEach(async () => {
  for (const s of open.splice(0)) await s.stop();
});

const recognizerOf = (transcribe: Recognizer["transcribe"]): Recognizer => ({ transcribe, live: async () => ({ push: async () => {}, commit: async () => "", close() {} }), warm: async () => {}, close() {} });

function serve(transcribe: Recognizer["transcribe"], speaker?: Speaker) {
  const server = startSpeechServer({ recognizer: recognizerOf(transcribe), speaker, token: TOKEN, version: "1.2.3" });
  open.push(server);
  return { server, call: caller(server.port, TOKEN) };
}

const caller = (port: number, token: string) => (path: string, init: RequestInit = {}) =>
  fetch(`http://127.0.0.1:${port}${path}`, { ...init, headers: { authorization: `Bearer ${token}`, ...(init.headers as Record<string, string>) } });

function form(sound: Uint8Array<ArrayBuffer> | null, fields: Record<string, string> = {}): RequestInit {
  const body = new FormData();
  if (sound) body.append("file", new Blob([sound], { type: "audio/ogg" }), "a.ogg");
  for (const [k, v] of Object.entries(fields)) body.append(k, v);
  return { method: "POST", body };
}
const SOUND = Uint8Array.of(1, 2, 3);
const WRITE = "/v1/audio/transcriptions";
const WARM = "/v1/warm";
const until = async (ok: () => boolean) => {
  for (let i = 0; i < 400 && !ok(); i++) await Bun.sleep(5);
  expect(ok()).toBe(true);
};

test("a recording comes back as text, with its language and prompt handed on", async () => {
  const seen: Clip[] = [];
  const { call } = serve(async (clip) => (seen.push(clip), "halo dunia"));
  const res = await call(WRITE, form(SOUND, { language: "id", prompt: "nama" }));
  expect([res.status, await res.json()]).toEqual([200, { text: "halo dunia" }]);
  expect(seen).toEqual([{ bytes: SOUND, mime: "audio/ogg", language: "id", prompt: "nama" }]);
});

test("no token or a wrong one is 401 and a web page is 403, on every route", async () => {
  let asked = 0;
  const { server, call } = serve(async () => `${asked++}`);
  for (const [path, init] of [["/health", {}], ["/v1/models", {}], [WRITE, form(SOUND)], ["/v1/audio/speech", { method: "POST" }], [WARM, { method: "POST" }], ["/x", {}]] as [string, RequestInit][]) {
    expect((await fetch(`http://127.0.0.1:${server.port}${path}`, init)).status).toBe(401);
    expect((await call(path, { ...init, headers: { authorization: `Bearer ${TOKEN}x` } })).status).toBe(401);
    expect((await call(path, { ...init, headers: { origin: "https://example.com" } })).status).toBe(403);
  }
  expect(asked).toBe(0);
});

test("health, models, an unknown address, and speaking without and with a voice", async () => {
  const { call } = serve(async () => "");
  expect(await (await call("/health")).json()).toEqual({ ok: true, pid: process.pid, version: "1.2.3" });
  const models = (await (await call("/v1/models")).json()) as { data: { id: string }[] };
  expect(models.data.map((m) => m.id)).toEqual(["tinyasr-id-ms", "tinyasr-en-es-it-pt"]);
  expect((await call("/v1/other")).status).toBe(404);
  expect((await call("/v1/audio/speech", { method: "POST" })).status).toBe(501);
  const voice = serve(async () => "", speakerOf(async (req) => new Response(`said ${await req.text()}`)));
  expect(await (await voice.call("/v1/audio/speech", { method: "POST", body: "halo" })).text()).toBe("said halo");
});

test("what cannot be written down has its own status; silence is an empty text", async () => {
  const says = async (transcribe: Recognizer["transcribe"], init: RequestInit) => {
    const res = await serve(transcribe).call(WRITE, init);
    return [res.status, JSON.stringify(await res.json())] as const;
  };
  const quiet = async () => "";
  expect(await says(quiet, form(SOUND))).toEqual([200, '{"text":""}']);
  expect((await says(quiet, form(new Uint8Array())))[0]).toBe(400);
  expect((await says(quiet, form(null)))[0]).toBe(400);
  expect((await says(quiet, { method: "POST", body: "no form" }))[0]).toBe(400);
  expect((await says(quiet, form(new Uint8Array(100 * 1024 * 1024 + 1))))[0]).toBe(413);
  expect(await says(async () => Promise.reject(new EngineError(415, "Not readable.")), form(SOUND))).toEqual([415, '{"error":{"message":"Not readable."}}']);
  const [status, text] = await says(async () => Promise.reject(new RangeError("words of the owner")), form(SOUND));
  expect(status).toBe(500);
  expect(text).toContain("RangeError");
  expect(text).not.toContain("owner");
});

test("warming answers when the model of the language is loaded, and says why it could not", async () => {
  const loaded = Promise.withResolvers<void>();
  const asked: object[] = [];
  let work: () => Promise<void> = () => loaded.promise;
  const server = startSpeechServer({ recognizer: { ...recognizerOf(async () => ""), warm: (o) => (asked.push(o), work()) }, token: TOKEN, version: "1" });
  open.push(server);
  const warm = async (body?: string) => {
    const res = await caller(server.port, TOKEN)(WARM, { method: "POST", body });
    return [res.status, await res.json()];
  };
  let answered = false;
  const first = warm('{"language":"ms"}').finally(() => (answered = true));
  await until(() => asked.length === 1);
  await Bun.sleep(20);
  expect(answered).toBe(false);
  loaded.resolve();
  expect(await first).toEqual([200, { ok: true }]);
  expect(asked).toEqual([{ language: "ms" }]);
  work = () => Promise.reject(new EngineError(503, "Not here yet."));
  expect(await warm('{"language":"id"}')).toEqual([503, { error: { message: "Not here yet." } }]);
  work = () => Promise.reject(new RangeError("inside"));
  expect(await warm('{"language":"id"}')).toEqual([500, { error: { message: "The listening model could not be loaded (RangeError)." } }]);
  for (const body of [undefined, "{", "null", '{"language":5}']) expect((await warm(body))[0]).toBe(400);
});

const speakerOf = (speak: Speaker["speak"], warm: Speaker["warm"] = async () => {}): Speaker => ({ speak, warm, close() {} });
const SPEAK = "/v1/audio/speech";

test("warming the voice asks the speaker, and is 501 without one", async () => {
  let warmed = 0;
  const { call } = serve(async () => "", speakerOf(async () => new Response(), async () => void warmed++));
  const res = await call(WARM, { method: "POST", body: '{"speak":true}' });
  expect([res.status, await res.json(), warmed]).toEqual([200, { ok: true }, 1]);
  const none = await serve(async () => "").call(WARM, { method: "POST", body: '{"speak":true}' });
  expect([none.status, await none.json()]).toEqual([501, { error: { message: "This computer can't speak yet." } }]);
});

test("a voice that fails names the kind of failure, never the text", async () => {
  const { call } = serve(async () => "", speakerOf(async (req) => Promise.reject(new TypeError(await req.text()))));
  const res = await call(SPEAK, { method: "POST", body: "words of the owner" });
  expect([res.status, await res.json()]).toEqual([500, { error: { message: "This could not be said (TypeError)." } }]);
});

test("the voice's answer is passed on unchanged", async () => {
  const sound = Uint8Array.of(82, 73, 70, 70, 0, 255);
  const { call } = serve(async () => "", speakerOf(async () => new Response(sound, { status: 201, headers: { "content-type": "audio/wav", "x-own": "1" } })));
  const res = await call(SPEAK, { method: "POST", body: "{}" });
  expect([res.status, res.headers.get("content-type"), res.headers.get("x-own")]).toEqual([201, "audio/wav", "1"]);
  expect(new Uint8Array(await res.arrayBuffer())).toEqual(sound);
});

test("speech is answered while a long recording is still being written down", async () => {
  const words = Promise.withResolvers<string>();
  let asked = false;
  const { call } = serve(() => ((asked = true), words.promise), speakerOf(async () => new Response("sound")));
  const written = call(WRITE, form(SOUND));
  await until(() => asked);
  expect(await (await call(SPEAK, { method: "POST", body: "{}" })).text()).toBe("sound");
  words.resolve("late");
  expect(await (await written).json()).toEqual({ text: "late" });
});

test("a caller who hangs up is noticed, and the server is busy exactly as long as he is there", async () => {
  let signal: AbortSignal | undefined;
  const { server, call } = serve((_, s) => new Promise((_, no) => ((signal = s), s.addEventListener("abort", () => no(s.reason)))));
  const gone = new AbortController();
  const answer = call(WRITE, { ...form(SOUND), signal: gone.signal }).catch((err: Error) => err.name);
  await until(() => !!signal);
  expect(server.busy()).toBe(true);
  expect((await call("/health")).status).toBe(200); // answers beside a running clip
  gone.abort();
  expect(await answer).toBe("AbortError");
  await until(() => signal!.aborted && !server.busy());
});

/** An engine in this process, with a clock that is moved by hand. */
function engine(o: Partial<EngineOptions> = {}) {
  const clock = { now: 1_000_000 };
  const over = { yes: false };
  const done = runEngine({ version: "1.0.0", recognizer: recognizerOf(async () => "x"), checkMs: 5, now: () => clock.now, ...o }).then(() => void (over.yes = true));
  const record = readRecord()!;
  return { clock, over, done, record, call: caller(record.port, record.token) };
}
const MINUTE = 60_000;

test("the engine's file is only for its owner, and 3 minutes without use end the engine and remove it", async () => {
  const e = engine();
  expect(e.record).toMatchObject({ pid: process.pid, version: "1.0.0" });
  expect(e.record.token.length).toBeGreaterThanOrEqual(43);
  if (process.platform !== "win32") expect(statSync(enginePath()).mode & 0o777).toBe(0o600);
  e.clock.now += 2 * MINUTE;
  expect((await e.call(WRITE, form(SOUND))).status).toBe(200); // use counts from here
  e.clock.now += 2 * MINUTE;
  expect((await e.call("/health")).status).toBe(200); // only looking is no use
  await Bun.sleep(30);
  expect(e.over.yes).toBe(false);
  e.clock.now += MINUTE;
  await e.done;
  expect(existsSync(enginePath())).toBe(false);
  expect(await e.call("/health").then(() => "open", () => "closed")).toBe("closed");
});

test("an open request keeps the engine alive, and the 3 minutes start after it", async () => {
  const words = Promise.withResolvers<string>();
  let asked = false;
  const e = engine({ recognizer: recognizerOf(() => ((asked = true), words.promise)) });
  const answer = e.call(WRITE, form(SOUND));
  await until(() => asked);
  e.clock.now += 60 * MINUTE;
  await Bun.sleep(30);
  expect(e.over.yes).toBe(false);
  words.resolve("late");
  expect(await (await answer).json()).toEqual({ text: "late" });
  await Bun.sleep(30);
  expect(e.over.yes).toBe(false);
  e.clock.now += 3 * MINUTE;
  await e.done;
});

test("an open live session keeps the engine alive, and the 3 minutes start after it", async () => {
  const e = engine();
  const ws = new WebSocket(`ws://127.0.0.1:${e.record.port}/v1/realtime`, { headers: { authorization: `Bearer ${e.record.token}` } } as unknown as string[]);
  await new Promise((r) => { ws.onmessage = r; });
  e.clock.now += 60 * MINUTE;
  await Bun.sleep(30);
  expect(e.over.yes).toBe(false);
  ws.close();
  await Bun.sleep(30);
  expect(e.over.yes).toBe(false);
  e.clock.now += 3 * MINUTE;
  await e.done;
});

test("an engine whose file belongs to another one ends and leaves that file alone", async () => {
  const e = engine();
  const other = { ...e.record, token: "another", pid: 1 };
  writeRecord(other);
  await e.done;
  expect(readRecord()).toEqual(other);
});
