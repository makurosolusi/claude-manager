import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Config } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { markActor } from "../src/server/access.guard.ts";
import { makeSpeechModule } from "../src/server/speech.api.ts";
import { makeSpeechUsageModule } from "../src/server/speech.usage.api.ts";
import type { ClipRow } from "../src/speech/speech.usage.ts";
import { LOCAL_BASE } from "../src/speech/local/local.here.ts";
import { SpeechHealth } from "../src/speech/speech.health.ts";
import { AUDIO_MAX_BYTES, SAY, WAKE_PROMPT } from "../src/speech/speech.listen.ts";
import type { MacVoice } from "../src/speech/speech.mac.ts";
import type { UsageRow } from "../src/speech/speech.types.ts";
import { fakeEngine, fakeFiles } from "./fixtures/speech/engine.fixture.ts";
import { useTempHome } from "./test.home.ts";

// The old keys (named, removed by the owner alone) are in speech.only.here.test.ts, the files in speech.files.api.test.ts.

useTempHome();
const SESSION = "s".repeat(64); // test-only dashboard token
const PORT = 5757;

let db: Database;
let cfg: Config;
let rows: UsageRow[];
let net: ReturnType<typeof fakeEngine>;
let mod: ReturnType<typeof makeSpeechModule>;
const makeMod = (builtIn: MacVoice | null = null) => makeSpeechModule({
  builtIn, // never this machine's own voice
  vault: { read: async () => null, remove: async () => false }, config: async () => cfg, rows: async () => rows, usage: async (r) => void rows.push(r),
  health: new SpeechHealth(), fetch: net.fetch, files: fakeFiles(),
});

beforeEach(() => {
  process.env.CM_LOCAL_SPEECH = "on";
  db = openDb();
  cfg = {} as Config;
  rows = [];
  net = fakeEngine();
  mod = makeMod();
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
  const res = await mod.write(req, db, path, { readOnly: false, token: SESSION }, PORT);
  return { status: res.status, body: (await res.json()) as any };
}
async function view(o: SendOpts = {}) {
  const req = new Request(`http://127.0.0.1:${PORT}/api/speech`, { headers: { "x-cm-token": SESSION, ...o.headers } });
  if (o.agent) markActor(req, "manager:abc");
  const res = (await mod.read(db, new URL(req.url), req, { readOnly: false, token: SESSION }, PORT))!;
  return { status: res.status, body: (await res.json()) as any };
}
/** A body that records whether anything read it. */
function watched(): { body: ReadableStream<Uint8Array>; read: () => boolean } {
  let pulled = false;
  return { body: new ReadableStream({ pull(c) { pulled = true; c.enqueue(new Uint8Array([1, 2, 3])); c.close(); } }, { highWaterMark: 0 }), read: () => pulled };
}
const audio = (headers: Record<string, string> = {}) => ({ headers: { "content-type": "audio/webm;codecs=opus", ...headers } });
const hear = (headers?: Record<string, string>) => send("POST", "/api/speech/transcribe", new Uint8Array([1, 2, 3]), audio(headers));

describe("the view", () => {
  test("both roles are ready; looking asks nothing of the engine and shows no address", async () => {
    const { body } = await view();
    expect(body).toMatchObject({ listenReady: true, speakReady: true, cant: { listen: null, speak: null }, oldKeys: [], providers: [{ id: "local", name: "This computer", status: "ready", free: true }] });
    expect(JSON.stringify(body)).not.toContain(LOCAL_BASE);
    expect([net.calls, net.outside]).toEqual([[], []]);
  });

  test("where this computer can't, a Mac can still speak but not listen; elsewhere neither", async () => {
    process.env.CM_LOCAL_SPEECH = "off";
    expect((await view()).body).toMatchObject({ listenReady: false, speakReady: false });
    expect((await view()).body.builtInVoice).toBeUndefined();
    mod = makeMod({ speak: async () => new Uint8Array(), lacks: async (lang) => lang !== "" });
    const mac = (await view()).body;
    expect(mac).toMatchObject({ listenReady: false, speakReady: true, builtInVoice: { only: true } });
    expect(["English", "Indonesian"]).toContain(mac.builtInVoice.lacks);
  });
});

describe("who may call /api/speech", () => {
  test("an agent gets 409 before the body is read, on every write route and the view", async () => {
    for (const [method, path] of [["POST", "/api/speech/transcribe"], ["DELETE", "/api/speech/key/openai"], ["POST", "/api/speech/files"]] as const) {
      const w = watched();
      expect((await send(method, path, w.body, { agent: true, ...audio() })).status).toBe(409);
      expect(w.read()).toBe(false);
    }
    expect((await view({ agent: true })).status).toBe(409);
  });

  test("another machine is refused before the body is read", async () => {
    const w = watched();
    expect((await send("POST", "/api/speech/transcribe", w.body, { headers: { "content-type": "audio/webm", "x-forwarded-for": "10.0.0.9" } })).status).toBe(403);
    expect(w.read()).toBe(false);
    expect(await view({ headers: { "x-forwarded-for": "10.0.0.9" } })).toMatchObject({ status: 403, body: { error: "Voice can only be changed on the computer running claude-manager." } });
    const owner = watched(); // the probe does see a read: the owner on this computer gets the body read
    await send("POST", "/api/speech/transcribe", owner.body, audio());
    expect(owner.read()).toBe(true);
  });

  test("the routes of the services that are gone are no routes", () => {
    for (const [method, path] of [["PUT", "/api/speech/key/openai"], ["PUT", "/api/speech/order"], ["PUT", "/api/speech/auto"], ["PUT", "/api/speech/address/openai"], ["POST", "/api/speech/test/openai"], ["POST", "/api/speech/check"]] as const) expect(mod.isWrite!(method, path)).toBe(false);
  });
});

describe("POST /api/speech/transcribe", () => {
  test("the transcript comes back and a usage row without the text is written", async () => {
    const r = await hear({ "x-audio-seconds": "3" });
    expect(r).toMatchObject({ status: 200, body: { text: "halo dunia", via: "local", seconds: 4 } });
    expect(rows).toMatchObject([{ id: "local", role: "listen", ok: true, usd: 0 }]);
    expect(JSON.stringify(rows)).not.toContain("halo");
  });

  test("a check for a call gets the hint and no usage row, and a failure leaves no mark on the health record", async () => {
    const health = new SpeechHealth();
    mod = makeSpeechModule({ builtIn: null, vault: { read: async () => null, remove: async () => false }, config: async () => cfg, usage: async (r) => void rows.push(r), health, fetch: net.fetch, files: fakeFiles() });
    expect(await hear({ "x-wake": "1" })).toMatchObject({ status: 200, body: { text: "halo dunia", via: "local" } });
    expect(net.calls[0]!.prompt).toBe(WAKE_PROMPT);
    net.status = 503;
    for (let i = 0; i < 2; i++) expect((await hear({ "x-wake": "1" })).status).toBe(422);
    expect(rows).toEqual([]);
    expect(health.view("local", "")).toEqual({ status: "ready", until: null });
    net.status = 200;
    await hear({ "x-wake": "yes" });
    expect(net.calls.at(-1)!.prompt).toBeUndefined();
    expect(rows).toHaveLength(1);
  });

  test("the row keeps why the live words were not used and how long after Stop, as known words and a number only", async () => {
    await hear({ "x-live": "timeout", "x-live-ms": "412" });
    await hear({ "x-live": "not-ready", "x-live-ms": "soon" });
    await hear({ "x-live": "halo dunia", "x-live-ms": "3" });
    expect(rows.map((r) => [(r as ClipRow).why, (r as ClipRow).afterMs])).toEqual([["timeout", 412], ["not-ready", undefined], [undefined, undefined]]);
    expect(JSON.stringify(rows)).not.toMatch(/halo|soon/);
  });

  test.each([["Indonesian", "id"], ["Spanish", "es"]])("owner language %s: the engine is asked for %s", async (ownerLanguage, lang) => {
    cfg = { ownerLanguage } as Config;
    expect((await hear()).status).toBe(200);
    expect(net.calls.map((c) => c.lang)).toEqual([lang]);
  });

  test("a recording over the limit has its own code; an engine that fails is plain words", async () => {
    expect(await hear({ "x-audio-seconds": "601" })).toMatchObject({ status: 422, body: { code: "too-long", error: SAY.big } });
    net.status = 503;
    expect(await hear()).toMatchObject({ status: 422, body: { code: "failed", error: "This computer could not listen just now; try again or type it." } });
  });

  test("an unreadable audio type is refused before the body is read; a body over the cap gets 413", async () => {
    const w = watched();
    const r = await send("POST", "/api/speech/transcribe", w.body, { headers: { "content-type": "text/plain" } });
    expect(r).toMatchObject({ status: 415, body: { code: "type" } });
    expect(w.read()).toBe(false);
    expect((await send("POST", "/api/speech/transcribe", new Uint8Array(AUDIO_MAX_BYTES + 1), audio())).status).toBe(413);
  });
});

test("GET /api/usage/speech sums the ledger per provider", async () => {
  const at = new Date().toISOString();
  const usage = makeSpeechUsageModule(async () => [{ at, id: "openai", role: "listen", ok: true, seconds: 12, usd: 0.0002 }]);
  const res = (await usage.read(db, new URL("http://127.0.0.1/api/usage/speech?since=7d")))!;
  const body = (await res.json()) as any;
  expect(body.providers).toEqual([expect.objectContaining({ id: "openai", listen: { n: 1, seconds: 12 } })]);
  expect(usage.isWrite("POST", "/api/usage/speech")).toBe(false);
});
