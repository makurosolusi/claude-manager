import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Config } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { markActor } from "../src/server/access.guard.ts";
import { makeSpeechModelsModule, TRY_AUDIO_MAX_BYTES, TRY_GAP_MS } from "../src/server/speech.models.api.ts";
import { SpeechHealth } from "../src/speech/speech.health.ts";
import { SAY } from "../src/speech/speech.listen.ts";
import type { UsageRow } from "../src/speech/speech.types.ts";
import { fakeEngine, fakeFiles, oldConfig, WAV } from "./fixtures/speech/engine.fixture.ts";
import { useTempHome } from "./test.home.ts";

// GET models and the Try routes, against a stand-in for the engine of this computer.

useTempHome();
const SESSION = "s".repeat(64); // test-only dashboard token
const PORT = 5757;

let db: Database;
let cfg: Config;
let rows: UsageRow[];
let clock: number;
let health: SpeechHealth;
let net: ReturnType<typeof fakeEngine>;
let mod: ReturnType<typeof makeSpeechModelsModule>;

beforeEach(() => {
  process.env.CM_LOCAL_SPEECH = "on";
  db = openDb();
  cfg = { ownerLanguage: "English" } as Config;
  rows = [];
  clock = 1_000_000;
  health = new SpeechHealth();
  net = fakeEngine();
  mod = makeSpeechModelsModule({
    vault: { read: async () => null, remove: async () => false }, config: async () => cfg, rows: async () => rows, usage: async (r) => void rows.push(r),
    health, fetch: net.fetch, files: fakeFiles(), now: () => clock,
  });
});
afterEach(() => {
  db.close();
  process.env.CM_LOCAL_SPEECH = "off";
});

interface SendOpts { agent?: boolean; headers?: Record<string, string> }
async function send(method: string, path: string, body?: BodyInit | null, o: SendOpts = {}) {
  const req = new Request(`http://127.0.0.1:${PORT}${path}`, {
    method, headers: { origin: `http://127.0.0.1:${PORT}`, "x-cm-token": SESSION, "content-type": "application/json", ...o.headers }, body: body ?? null,
  });
  if (o.agent) markActor(req, "manager:abc");
  return mod.write(req, db, new URL(req.url).pathname, { readOnly: false, token: SESSION }, PORT);
}
const post = (path: string, body: unknown, o?: SendOpts) => send("POST", path, JSON.stringify(body), o);
const said = async (res: Response) => ({ status: res.status, body: (await res.json()) as any });
async function models(role: string, o: SendOpts = {}) {
  const req = new Request(`http://127.0.0.1:${PORT}/api/speech/models?role=${role}`, { headers: { "x-cm-token": SESSION, ...o.headers } });
  if (o.agent) markActor(req, "manager:abc");
  return said((await mod.read(db, new URL(req.url), req, { readOnly: false, token: SESSION }, PORT))!);
}
function watched(): { body: ReadableStream<Uint8Array>; read: () => boolean } {
  let pulled = false;
  return { body: new ReadableStream({ pull(c) { pulled = true; c.enqueue(new Uint8Array([1, 2, 3])); c.close(); } }, { highWaterMark: 0 }), read: () => pulled };
}
const audio = { headers: { "content-type": "audio/webm" } };
const LISTEN = "/api/speech/try/listen";
const SPEAK = "/api/speech/try/speak";
const PREVIEW = "/api/speech/preview";
const CLIP = new Uint8Array([1, 2, 3]);

describe("who may call", () => {
  test("an agent gets 409 and another machine 403, before any body is read", async () => {
    for (const path of [LISTEN, SPEAK, PREVIEW]) {
      const a = watched();
      expect((await send("POST", path, a.body, { agent: true, ...audio })).status).toBe(409);
      expect(a.read()).toBe(false);
      const r = watched();
      expect((await send("POST", path, r.body, { headers: { ...audio.headers, "x-forwarded-for": "10.0.0.9" } })).status).toBe(403);
      expect(r.read()).toBe(false);
    }
    expect((await models("listen", { agent: true })).status).toBe(409);
    expect((await models("listen", { headers: { "x-forwarded-for": "10.0.0.9" } })).status).toBe(403);
  });

  test("an unreadable audio type gets 415 before the body is read", async () => {
    const w = watched();
    expect((await send("POST", LISTEN, w.body, { headers: { "content-type": "text/plain" } })).status).toBe(415);
    expect(w.read()).toBe(false);
  });

  test("choosing another service is no route any more", () => {
    for (const path of ["/api/speech/choice", "/api/speech/custom"]) expect(mod.isWrite!("PUT", path)).toBe(false);
  });
});

describe("GET /api/speech/models", () => {
  test("only this computer's models, the one for the owner's language in use, whatever was chosen before", async () => {
    cfg = oldConfig();
    const listen = await models("listen");
    expect(listen.body).toMatchObject({ role: "listen", lang: "id", using: { id: "local", model: "tinyasr-id-ms" }, recommended: { id: "local", model: "tinyasr-id-ms" }, then: [] });
    const speak = await models("speak");
    expect(speak.body.using).toEqual({ id: "local", model: "supertonic-3", voice: "F3" });
    for (const r of [listen, speak]) {
      expect(r.body.providers.map((p: any) => p.id)).toEqual(["local"]);
      expect(r.body.models.length).toBeGreaterThan(0);
      expect(r.body.models.every((m: any) => m.provider === "local")).toBe(true);
    }
    expect([net.calls, net.outside]).toEqual([[], []]);
  });

  test("a language it can't hear, or a machine without the engine: nothing in use; a bad role is refused", async () => {
    cfg = { ownerLanguage: "French" } as Config;
    expect((await models("listen")).body.using).toBeNull();
    expect((await models("speak")).body.using).not.toBeNull();
    process.env.CM_LOCAL_SPEECH = "off";
    expect((await models("speak")).body).toMatchObject({ using: null, models: [], providers: [] });
    expect((await models("sing")).status).toBe(400);
  });
});

describe("POST /api/speech/try/listen", () => {
  test("this computer hears it; the row is marked try and holds no words", async () => {
    expect(await said(await send("POST", LISTEN, CLIP, audio))).toEqual({ status: 200, body: { text: "halo dunia", id: "local", model: "tinyasr-en-es-it-pt", ms: 0, seconds: 4, usd: 0 } });
    expect(net.calls).toEqual([{ path: "/audio/transcriptions", model: "tinyasr-en-es-it-pt", lang: "en" }]);
    expect(rows).toMatchObject([{ id: "local", role: "listen", ok: true, try: true, usd: 0 }]);
    expect(JSON.stringify(rows)).not.toContain("halo");
  });

  test("one try at a time per role: a second within the gap gets 429, after the gap it runs", async () => {
    expect((await send("POST", LISTEN, CLIP, audio)).status).toBe(200);
    expect(await said(await send("POST", LISTEN, CLIP, audio))).toEqual({ status: 429, body: { error: "One try at a time." } });
    clock += TRY_GAP_MS;
    expect((await send("POST", LISTEN, CLIP, audio)).status).toBe(200);
  });

  test("over 2 MB or a minute is refused; a failing engine says so, and a try never marks health", async () => {
    expect((await send("POST", LISTEN, new Uint8Array(TRY_AUDIO_MAX_BYTES + 1), audio)).status).toBe(413);
    clock += TRY_GAP_MS;
    expect(await said(await send("POST", LISTEN, CLIP, { headers: { ...audio.headers, "x-audio-seconds": "61" } }))).toMatchObject({ status: 422, body: { code: "too-long" } });
    net.status = 500;
    for (let i = 0; i < 3; i++) {
      clock += TRY_GAP_MS;
      expect(await said(await send("POST", LISTEN, CLIP, audio))).toMatchObject({ status: 422, body: { code: "failed" } });
    }
    expect(health.view("local", "")).toMatchObject({ status: "ready", until: null });
    expect(rows.at(-1)).toMatchObject({ ok: false, cls: "server", try: true });
  });
});

describe("POST /api/speech/preview", () => {
  test("a miss speaks once and stores; the second preview is a hit with no engine call and no usage row", async () => {
    const first = await post(PREVIEW, { voice: "F2" });
    expect([first.status, first.headers.get("x-speech-cached"), first.headers.get("content-type")]).toEqual([200, "0", "audio/wav"]);
    expect(new Uint8Array(await first.arrayBuffer())).toEqual(WAV);
    expect(rows).toMatchObject([{ role: "speak", try: true, ok: true }]);
    const second = await post(PREVIEW, { voice: "F2" }); // same clock: a hit takes no lock, so no 429
    expect([second.status, second.headers.get("x-speech-cached"), second.headers.get("x-speech-usd")]).toEqual([200, "1", "0"]);
    expect(new Uint8Array(await second.arrayBuffer())).toEqual(WAV);
    expect([net.calls.length, rows.length]).toEqual([1, 1]);
  });

  test("another voice is another sample; a miss right after a miss is 429", async () => {
    expect((await post(PREVIEW, { voice: "M3" })).status).toBe(200);
    expect((await post(PREVIEW, { voice: "M4" })).status).toBe(429);
    clock += TRY_GAP_MS;
    expect((await post(PREVIEW, { voice: "M4" })).status).toBe(200);
    expect(net.calls.map((c) => c.voice)).toEqual(["M3", "M4"]);
  });

  test("a bad voice is a 400; a failing engine a 422 with a row, and nothing is stored", async () => {
    expect((await post(PREVIEW, { voice: "no spaces!" })).status).toBe(400);
    net.status = 500;
    expect(await said(await post(PREVIEW, { voice: "M5" }))).toMatchObject({ status: 422, body: { code: "failed" } });
    expect(rows).toMatchObject([{ ok: false, cls: "server", try: true }]);
    net.status = 200;
    clock += TRY_GAP_MS;
    expect((await post(PREVIEW, { voice: "M5" })).headers.get("x-speech-cached")).toBe("0");
  });
});

describe("POST /api/speech/try/speak", () => {
  test("answers the audio with its type and the cost headers; the row is marked try", async () => {
    const res = await post(SPEAK, { voice: "M1", text: "Hello there." });
    expect([res.status, res.headers.get("content-type"), res.headers.get("x-speech-ms"), res.headers.get("x-speech-usd")]).toEqual([200, "audio/wav", "0", "0"]);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(WAV);
    expect(net.calls).toEqual([{ path: "/audio/speech", model: "supertonic-3", voice: "M1", input: "Hello there." }]);
    expect(rows).toMatchObject([{ id: "local", role: "speak", ok: true, chars: 12, try: true, model: "supertonic-3" }]);
  });

  test("text over 300 characters or none is refused, and a machine without the engine says why, before any call", async () => {
    for (const text of ["a".repeat(301), " ", 7]) {
      expect((await post(SPEAK, { voice: "F1", text })).status).toBe(400);
      clock += TRY_GAP_MS;
    }
    process.env.CM_LOCAL_SPEECH = "off";
    expect(await said(await post(SPEAK, { voice: "F1", text: "Halo." }))).toEqual({ status: 422, body: { error: SAY.cantHere, code: "failed" } });
    expect([net.calls, rows]).toEqual([[], []]);
  });
});
