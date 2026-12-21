import type { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { Config } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { markActor } from "../src/server/access.guard.ts";
import { makeSpeechModule } from "../src/server/speech.api.ts";
import { makeSpeechUsageModule } from "../src/server/speech.usage.api.ts";
import { SpeechHealth } from "../src/speech/speech.health.ts";
import { AUDIO_MAX_BYTES } from "../src/speech/speech.listen.ts";
import type { UsageRow } from "../src/speech/speech.types.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const SESSION = "s".repeat(64); // test-only dashboard token
const PORT = 5757;
const GROQ_KEY = "g".repeat(24); // test-only
const BAD_KEY = "b".repeat(24); // test-only

let db: Database;
let vault: Map<string, string>;
let cfg: Config;
let rows: UsageRow[];
let mod: ReturnType<typeof makeSpeechModule>;
let transcribeStatus = 200;
let seenAuth: string[] = [];
let seenLang: unknown[] = [];
let fake: ReturnType<typeof Bun.serve>;

beforeAll(() => {
  fake = Bun.serve({
    port: 0,
    fetch(req) {
      const auth = req.headers.get("authorization") ?? "";
      seenAuth.push(auth);
      const path = new URL(req.url).pathname;
      if (auth.endsWith(BAD_KEY)) return new Response("no", { status: 401 });
      if (path === "/models") return Response.json({ data: [] });
      if (path === "/audio/transcriptions") {
        if (transcribeStatus !== 200) return new Response("busy", { status: transcribeStatus, headers: { "retry-after": "120" } });
        return req.formData().then((f) => { seenLang.push(f.get("language")); return Response.json({ text: "halo dunia", duration: 3 }); });
      }
      return new Response("not found", { status: 404 });
    },
  });
});
afterAll(() => fake.stop(true));

beforeEach(() => {
  db = openDb();
  vault = new Map();
  cfg = {} as Config;
  rows = [];
  transcribeStatus = 200;
  seenAuth = [];
  seenLang = [];
  const base = `http://127.0.0.1:${fake.port}`;
  mod = makeSpeechModule({
    vault: { read: async (n) => vault.get(n) ?? null, put: async (n, v) => void vault.set(n, v), remove: async (n) => vault.delete(n) },
    config: async () => cfg,
    write: async (key, value) => { cfg = { ...cfg, speech: { ...cfg.speech, [key.split(".")[1]!]: value } } as Config; },
    rows: async () => rows,
    usage: async (r) => void rows.push(r),
    health: new SpeechHealth(),
    base: { groq: base, openrouter: base },
  });
});
afterEach(() => db.close());

interface SendOpts { agent?: boolean; headers?: Record<string, string> }
async function send(method: string, path: string, body?: BodyInit | null, o: SendOpts = {}) {
  const req = new Request(`http://127.0.0.1:${PORT}${path}`, {
    method, headers: { origin: `http://127.0.0.1:${PORT}`, "x-cm-token": SESSION, "content-type": "application/json", ...o.headers }, body: body ?? null,
  });
  if (o.agent) markActor(req, "manager:abc");
  const res = await mod.write(req, db, path, { readOnly: false, token: SESSION }, PORT);
  return { status: res.status, body: (await res.json()) as any };
}
const json = (method: string, path: string, body: unknown, o?: SendOpts) => send(method, path, JSON.stringify(body), o);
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

describe("who may call /api/speech", () => {
  test("an agent gets 409 before the body is read, on every write route and the view", async () => {
    for (const [method, path] of [["POST", "/api/speech/transcribe"], ["PUT", "/api/speech/key/groq"], ["PUT", "/api/speech/order"]] as const) {
      const w = watched();
      const r = await send(method, path, w.body, { agent: true, ...audio() });
      expect(r.status).toBe(409);
      expect(w.read()).toBe(false);
    }
    expect((await view({ agent: true })).status).toBe(409);
  });

  test("another machine is refused before the body is read", async () => {
    const w = watched();
    const r = await send("POST", "/api/speech/transcribe", w.body, { headers: { "content-type": "audio/webm", "x-forwarded-for": "10.0.0.9" } });
    expect(r.status).toBe(403);
    expect(w.read()).toBe(false);
    const remote = await view({ headers: { "x-forwarded-for": "10.0.0.9" } });
    expect(remote.status).toBe(403);
    expect((remote.body as { error: string }).error).toBe("Speech keys can only be changed on the computer running claude-manager.");
    const owner = watched(); // the probe does see a read: the owner on this computer gets the body read
    await send("POST", "/api/speech/transcribe", owner.body, audio());
    expect(owner.read()).toBe(true);
  });
});

describe("keys", () => {
  test("a key is stored, checked with the provider, and never echoed by any answer", async () => {
    const r = await json("PUT", "/api/speech/key/groq", { token: ` ${GROQ_KEY} ` });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ saved: true, works: true });
    expect(vault.get("speech-key-groq")).toBe(GROQ_KEY);
    expect(seenAuth).toEqual([`Bearer ${GROQ_KEY}`]);
    const v = await view();
    expect(v.body.providers.find((p: any) => p.id === "groq")).toMatchObject({ keySaved: true, status: "ready", keyUrl: "https://console.groq.com/keys" });
    expect(JSON.stringify([r.body, v.body])).not.toContain(GROQ_KEY);
  });

  test("a refused key says so without the key; a bad shape is refused without echo; delete removes it", async () => {
    const r = await json("PUT", "/api/speech/key/openrouter", { token: BAD_KEY });
    expect(r.body.works).toBe(false);
    expect(r.body.why).toContain("OpenRouter refused this key");
    expect(JSON.stringify(r.body)).not.toContain(BAD_KEY);
    const v = await view(); // the refused key reads Refused, and nothing speaks or listens with it
    expect(v.body.providers.find((p: any) => p.id === "openrouter")).toMatchObject({ keySaved: true, status: "refused" });
    expect(v.body).toMatchObject({ listenReady: false, speakReady: false });
    const bad = await json("PUT", "/api/speech/key/groq", { token: "has space in it 1234" });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).not.toContain("has space");
    expect((await json("PUT", "/api/speech/key/openrouter", { token: "has space in it 1234" })).body.error).toStartWith("That does not look like an OpenRouter key");
    expect((await json("PUT", "/api/speech/key/nope", { token: GROQ_KEY })).status).toBe(404);
    expect((await send("DELETE", "/api/speech/key/openrouter")).body).toEqual({ removed: true });
    expect(vault.has("speech-key-openrouter")).toBe(false);
  });

  test("the server provider keeps the tts-token key and is not checked", async () => {
    expect((await json("PUT", "/api/speech/key/server", { token: GROQ_KEY })).body).toEqual({ saved: true, works: null });
    expect(vault.get("tts-token")).toBe(GROQ_KEY);
  });
});

describe("order", () => {
  test("writes speech.listen and answers the new view", async () => {
    const r = await json("PUT", "/api/speech/order", { role: "listen", ids: ["openrouter", "groq"] });
    expect(r.status).toBe(200);
    expect(cfg.speech?.listen).toEqual(["openrouter", "groq"]);
    expect(r.body.providers.find((p: any) => p.id === "openrouter").listen).toBe(0);
  });

  test("ordering by hand turns Automatic off; PUT /auto turns it back on and answers the view", async () => {
    expect((await view()).body).toMatchObject({ auto: true, saved: { speak: ["server", "openrouter"] }, monthUsd: 0, last: { listen: null, speak: null } });
    await json("PUT", "/api/speech/order", { role: "speak", ids: ["openrouter"] });
    expect(cfg.speech).toMatchObject({ speak: ["openrouter"], auto: false });
    const r = await json("PUT", "/api/speech/auto", { auto: true });
    expect(r.status).toBe(200);
    expect(cfg.speech?.auto).toBe(true);
    expect(r.body).toMatchObject({ auto: true, saved: { speak: ["openrouter"] } });
    expect(r.body.providers.find((p: any) => p.id === "server")).toMatchObject({ speak: 0, free: false, health: { calls7d: 0 } });
    expect((await json("PUT", "/api/speech/auto", { auto: "yes" })).status).toBe(400);
  });

  test("refuses a wrong role, an unknown or duplicate id, an empty list and a provider that can't do the role", async () => {
    for (const body of [{ role: "sing", ids: ["groq"] }, { role: "listen", ids: ["x"] }, { role: "listen", ids: ["groq", "groq"] }, { role: "listen", ids: [] }, { role: "listen", ids: ["server"] }, { role: "speak", ids: ["groq"] }]) {
      expect((await json("PUT", "/api/speech/order", body)).status).toBe(400);
    }
    expect(cfg.speech).toBeUndefined();
  });
});

describe("POST /api/speech/check", () => {
  const runCheck = (o?: SendOpts) => json("POST", "/api/speech/check", {}, o); // the write guard wants a JSON body
  test("checks each provider with a key, never echoes one, writes no usage, and marks a refused key", async () => {
    vault.set("speech-key-groq", GROQ_KEY);
    vault.set("speech-key-openrouter", BAD_KEY);
    vault.set("tts-token", GROQ_KEY);
    cfg = { voice: { baseUrl: `http://127.0.0.1:${fake.port}` } } as Config;
    const r = await runCheck();
    expect(r.status).toBe(200);
    const by = Object.fromEntries(r.body.results.map((x: any) => [x.id, x]));
    expect(by.groq).toMatchObject({ works: true, ms: expect.any(Number) });
    expect(by.server).toMatchObject({ works: true, ms: expect.any(Number) }); // reachable at /models
    expect(by.openrouter).toMatchObject({ works: false, ms: null, why: expect.stringContaining("refused") });
    expect(JSON.stringify(r.body)).not.toContain(GROQ_KEY);
    expect(JSON.stringify(r.body)).not.toContain(BAD_KEY);
    expect(rows).toEqual([]);
    expect((await view()).body.providers.find((p: any) => p.id === "openrouter").status).toBe("refused");
  });

  test("no keys: no results; two calls at once share one run", async () => {
    vault.set("speech-key-groq", GROQ_KEY);
    const [a, b] = await Promise.all([runCheck(), runCheck()]);
    expect(a.body).toEqual(b.body);
    expect(seenAuth).toHaveLength(1);
    vault.clear();
    expect((await runCheck()).body).toEqual({ results: [] });
  });

  test("a speech server that does not answer: works null with a plain reason", async () => {
    vault.set("tts-token", GROQ_KEY);
    cfg = { voice: { baseUrl: "http://127.0.0.1:1" } } as Config; // nothing listens on port 1
    expect((await runCheck()).body.results).toEqual([{ id: "server", works: null, ms: null, why: "Speech server is not answering." }]);
  });

  test("an agent gets 409 and another machine 403, before any provider is asked", async () => {
    vault.set("speech-key-groq", GROQ_KEY);
    const w = watched();
    expect((await send("POST", "/api/speech/check", w.body, { agent: true })).status).toBe(409);
    expect(w.read()).toBe(false);
    expect((await send("PUT", "/api/speech/auto", JSON.stringify({ auto: false }), { agent: true })).status).toBe(409);
    expect((await runCheck({ headers: { "x-forwarded-for": "10.0.0.9" } })).status).toBe(403);
    expect(seenAuth).toEqual([]);
  });
});

describe("POST /api/speech/transcribe", () => {
  test("no key: 422 with the Settings line and code no-key", async () => {
    const r = await send("POST", "/api/speech/transcribe", new Uint8Array([1, 2, 3]), audio());
    expect(r.status).toBe(422);
    expect(r.body.code).toBe("no-key");
    expect(r.body.error).toContain("Settings › Speech providers");
  });

  test("with a key the transcript comes back and a usage row without the text is written", async () => {
    vault.set("speech-key-groq", GROQ_KEY);
    const r = await send("POST", "/api/speech/transcribe", new Uint8Array([1, 2, 3]), audio({ "x-audio-seconds": "3" }));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ text: "halo dunia", via: "groq", seconds: 3 });
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain("halo");
  });

  test("no owner language set: no language goes to the provider, so it detects the spoken one", async () => {
    vault.set("speech-key-groq", GROQ_KEY);
    expect((await send("POST", "/api/speech/transcribe", new Uint8Array([1, 2, 3]), audio())).status).toBe(200);
    expect(seenLang).toEqual([null]);
  });

  test("owner language Indonesian: the provider is asked for id", async () => {
    vault.set("speech-key-groq", GROQ_KEY);
    cfg = { ownerLanguage: "Indonesian" } as Config;
    expect((await send("POST", "/api/speech/transcribe", new Uint8Array([1, 2, 3]), audio())).status).toBe(200);
    expect(seenLang).toEqual(["id"]);
  });

  test("a provider at its limit gives code rate", async () => {
    vault.set("speech-key-groq", GROQ_KEY);
    transcribeStatus = 429;
    const r = await send("POST", "/api/speech/transcribe", new Uint8Array([1, 2, 3]), audio());
    expect(r.status).toBe(422);
    expect(r.body.code).toBe("rate");
  });

  test("an unreadable audio type is refused before the body is read; a body over the cap gets 413", async () => {
    const w = watched();
    const r = await send("POST", "/api/speech/transcribe", w.body, { headers: { "content-type": "text/plain" } });
    expect(r.status).toBe(415);
    expect(r.body.code).toBe("type");
    expect(w.read()).toBe(false);
    const big = await send("POST", "/api/speech/transcribe", new Uint8Array(AUDIO_MAX_BYTES + 1), audio());
    expect(big.status).toBe(413);
  });
});

test("GET /api/usage/speech sums the ledger per provider", async () => {
  const at = new Date().toISOString();
  const usage = makeSpeechUsageModule(async () => [{ at, id: "groq", role: "listen", ok: true, seconds: 12, usd: 0.0002 }]);
  const res = (await usage.read(db, new URL("http://127.0.0.1/api/usage/speech?since=7d")))!;
  const body = (await res.json()) as any;
  expect(body.providers).toEqual([expect.objectContaining({ id: "groq", listen: { n: 1, seconds: 12 } })]);
  expect(usage.isWrite("POST", "/api/usage/speech")).toBe(false);
});
