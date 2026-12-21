import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { openDb } from "../src/db/db.schema.ts";
import { HostCallError, HostDownError, type CallOptions } from "../src/host/host.client.ts";
import type { HostCall } from "../src/host/host.types.ts";
import { markActor } from "../src/server/access.guard.ts";
import { makeVoiceModule, VOICE_SETTING_KEYS } from "../src/server/voice.api.ts";
import { VOICE_DEFAULTS } from "../src/voice/voice.config.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const SESSION = "s".repeat(64); // test-only dashboard token
const PORT = 5757;
const STATUS = { enabled: true, token: true, route: "computer", presence: {}, lastSpokenAt: null, lastError: null, spokenThisHour: 0, voices: ["F1", "M1"] };

let db: Database;
let calls: { verb: string; args: unknown; opts?: CallOptions }[];
let writes: [string, unknown][];
let vaultKey: string | null; // the fake secret vault
let reply: (req: HostCall) => unknown;
let mod: ReturnType<typeof makeVoiceModule>;

interface SendOpts { agent?: boolean; headers?: Record<string, string> }
async function send(method: string, path: string, body?: unknown, o: SendOpts = {}) {
  const req = new Request(`http://127.0.0.1:${PORT}${path}`, {
    method, headers: { origin: `http://127.0.0.1:${PORT}`, "x-cm-token": SESSION, "content-type": "application/json", ...o.headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (o.agent) markActor(req, "manager:abc");
  const res = await mod.write(req, db, path, { readOnly: false, token: SESSION }, PORT);
  return { status: res.status, body: (await res.json()) as any };
}
async function get(o: SendOpts = {}) {
  const req = new Request(`http://127.0.0.1:${PORT}/api/voice`, { headers: { "x-cm-token": SESSION, ...o.headers } });
  if (o.agent) markActor(req, "manager:abc");
  const res = (await mod.read(db, new URL(req.url), req, { readOnly: false, token: SESSION }, PORT))!;
  return { status: res.status, body: (await res.json()) as any };
}

beforeEach(() => {
  db = openDb();
  calls = [];
  writes = [];
  vaultKey = null;
  reply = () => STATUS;
  mod = makeVoiceModule(async (req, opts) => { calls.push({ verb: req.verb, args: req.args, opts }); return reply(req); }, async (key, value) => { writes.push([key, value]); },
    { has: async () => vaultKey !== null, put: async (k) => { vaultKey = k; }, remove: async () => { const had = vaultKey !== null; vaultKey = null; return had; } });
});
afterEach(() => db.close());

describe("GET /api/voice", () => {
  test("answers the settings (defaults when none are saved) and the host status", async () => {
    const r = await get();
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ settings: VOICE_DEFAULTS, keySaved: false, speakReady: false, status: STATUS });
    expect(VOICE_DEFAULTS.enabled).toBe(true);
    expect(calls.map((c) => c.verb)).toEqual(["voice.status"]);
  });

  test("the response speed of spoken replies comes in status.timing, as the host keeps it", async () => {
    const timing = [{ turn: "t1", managerId: "m1", ownerAt: 1000, firstDeltaAt: 2500, firstClipReadyAt: 3200, firstClipSentAt: 3300, chunks: 3, ttsMs: [700, 900, null] }];
    reply = () => ({ ...STATUS, timing });
    expect((await get()).body.status.timing).toEqual(timing);
  });

  test("a stopped host says hostDown; a host that does not know voice yet says hostOld; both give status null", async () => {
    reply = () => { throw new HostDownError("down"); };
    expect((await get()).body).toEqual({ settings: VOICE_DEFAULTS, keySaved: false, speakReady: false, status: null, hostDown: true });
    reply = () => { throw new HostCallError('unknown verb "voice.status"', 400); };
    expect((await get()).body).toEqual({ settings: VOICE_DEFAULTS, keySaved: false, speakReady: false, status: null, hostOld: true });
  });

  test("speakReady counts any speaking provider's key, not only the speech server key", async () => {
    let speaks = true; // e.g. only an OpenRouter key is saved
    mod = makeVoiceModule(async () => STATUS, async () => {}, { has: async () => false, put: async () => {}, remove: async () => false, speaks: async () => speaks });
    expect((await get()).body).toMatchObject({ keySaved: false, speakReady: true });
    speaks = false;
    expect((await get()).body).toMatchObject({ keySaved: false, speakReady: false });
  });

  test("the speech server key goes to the vault, is never returned, and an agent is refused", async () => {
    const KEY = "k".repeat(20); // test-only
    const r = await send("PUT", "/api/voice/key", { token: ` ${KEY} ` });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ saved: true });
    expect(JSON.stringify(r.body)).not.toContain(KEY);
    expect(vaultKey).toBe(KEY);
    const view = await get();
    expect(view.body.keySaved).toBe(true);
    expect(JSON.stringify(view.body)).not.toContain(KEY);
    const bad = await send("PUT", "/api/voice/key", { token: "has space in it 1234" });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.body)).not.toContain("has space");
    expect((await send("PUT", "/api/voice/key", { token: KEY + "z" }, { agent: true })).status).toBe(409);
    expect(vaultKey).toBe(KEY);
    expect((await send("DELETE", "/api/voice/key", undefined, { agent: true })).status).toBe(409);
    expect((await send("DELETE", "/api/voice/key")).body).toEqual({ removed: true });
    expect(vaultKey).toBeNull();
  });

  test("an agent gets 409, and a browser that is not on this computer is refused", async () => {
    expect((await get({ agent: true })).status).toBe(409);
    expect((await get({ headers: { "x-forwarded-for": "10.0.0.9" } })).status).toBe(403);
    expect(calls).toEqual([]);
  });
});

describe("PUT /api/voice/settings", () => {
  test("writes a whitelisted voice.* key through the config writer", async () => {
    const r = await send("PUT", "/api/voice/settings", { key: "awayMin", value: 10 });
    expect(r.status).toBe(200);
    expect(writes).toEqual([["awayMin", 10]]);
    expect(r.body.settings).toEqual(VOICE_DEFAULTS);
  });

  test("every other key is refused before anything is written", async () => {
    for (const key of ["token", "tts-token", "../telegram.enabled", "soundVolume", "__proto__"]) {
      const r = await send("PUT", "/api/voice/settings", { key, value: "x" });
      expect(r.status).toBe(400);
    }
    expect((await send("PUT", "/api/voice/settings", { key: "where" })).status).toBe(400);
    expect(writes).toEqual([]);
    expect(VOICE_SETTING_KEYS).toContain("baseUrl");
  });

  test("an agent gets 409 and nothing is written", async () => {
    expect((await send("PUT", "/api/voice/settings", { key: "enabled", value: false }, { agent: true })).status).toBe(409);
    expect(writes).toEqual([]);
  });
});

describe("POST /api/voice/test and /seen", () => {
  test("test passes where to the host with a long timeout", async () => {
    reply = () => ({ ok: true, ms: 900 });
    const r = await send("POST", "/api/voice/test", { where: "computer" });
    expect(r.body).toEqual({ ok: true, ms: 900 });
    expect(calls).toEqual([{ verb: "voice.test", args: { where: "computer" }, opts: { timeoutMs: 40_000 } }]);
    expect((await send("POST", "/api/voice/test", { where: "auto" })).status).toBe(400);
    expect((await send("POST", "/api/voice/test", { where: "telegram" })).status).toBe(400); // no voice notes on Telegram
  });

  test("test where=here and a preview pass through and answer the clip id; an agent may not preview", async () => {
    reply = () => ({ ok: true, ms: 300, id: "clip-1" });
    expect((await send("POST", "/api/voice/test", { where: "here" })).body).toEqual({ ok: true, ms: 300, id: "clip-1" });
    expect((await send("POST", "/api/voice/preview", { voice: " M2 " })).body).toEqual({ ok: true, ms: 300, id: "clip-1" });
    expect(calls.at(-1)).toEqual({ verb: "voice.preview", args: { voice: "M2" }, opts: { timeoutMs: 40_000 } });
    expect((await send("POST", "/api/voice/preview", {})).status).toBe(400);
    expect((await send("POST", "/api/voice/preview", { voice: "F1" }, { agent: true })).status).toBe(409);
  });

  test("a host whose voice could not start passes its reason through instead of the update text", async () => {
    reply = () => ({ ...STATUS, running: false, reason: "The voice could not start: boom" });
    const r = await get();
    expect(r.body.status).toMatchObject({ running: false, reason: "The voice could not start: boom" });
    expect(r.body.hostOld).toBeUndefined();
  });

  test("test on a host without voice says it starts after the next update", async () => {
    reply = () => { throw new HostCallError('unknown verb "voice.test"', 400); };
    const r = await send("POST", "/api/voice/test", {});
    expect(r.status).toBe(503);
    expect(r.body.error).toContain("after the next update");
  });

  test("seen passes visible and audio to the host, is quiet when the host is down, and is refused for an agent", async () => {
    const seen = { visible: true, audio: false, input: false };
    expect((await send("POST", "/api/voice/seen", seen)).body).toEqual({ ok: true });
    expect(calls.at(-1)).toMatchObject({ verb: "voice.seen", args: seen });
    expect((await send("POST", "/api/voice/seen", { ...seen, input: "yes" })).status).toBe(400);
    expect((await send("POST", "/api/voice/seen", {})).status).toBe(400);
    reply = () => { throw new HostDownError("down"); };
    const r = await send("POST", "/api/voice/seen", seen);
    expect([r.status, r.body]).toEqual([200, { ok: false }]);
    expect((await send("POST", "/api/voice/seen", seen, { agent: true })).status).toBe(409);
  });
});

describe("GET /api/voice/clip/:id", () => {
  const clip = (id: string, o: SendOpts = {}) => {
    const req = new Request(`http://127.0.0.1:${PORT}/api/voice/clip/${id}`, { headers: { "x-cm-token": SESSION, ...o.headers } });
    if (o.agent) markActor(req, "manager:abc");
    return mod.read(db, new URL(req.url), req, { readOnly: false, token: SESSION }, PORT) as Promise<Response>;
  };

  test("answers the host's base64 as audio/mpeg, never cached", async () => {
    reply = () => Buffer.from([1, 2, 3, 4]).toString("base64");
    const res = await clip("abc-123");
    expect([res.status, res.headers.get("content-type"), res.headers.get("cache-control")]).toEqual([200, "audio/mpeg", "no-store"]);
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([1, 2, 3, 4]);
    expect(calls).toMatchObject([{ verb: "voice.clip", args: { id: "abc-123" } }]);
  });

  test("a clip that is gone or a host that does not know voice gives 404; a bad id is not routed", async () => {
    reply = () => null;
    expect((await clip("gone")).status).toBe(404);
    reply = () => { throw new HostCallError('unknown verb "voice.clip"', 400); };
    expect((await clip("gone")).status).toBe(404);
    expect(mod.matches("/api/voice/clip/../x")).toBe(false);
    expect(mod.matches("/api/voice/clip/ok_1")).toBe(true);
  });

  test("an agent gets 409 and a remote browser is refused, before the host is asked", async () => {
    expect((await clip("a", { agent: true })).status).toBe(409);
    expect((await clip("a", { headers: { "x-forwarded-for": "10.0.0.9" } })).status).toBe(403);
    expect(calls).toEqual([]);
  });
});

describe("/api/voice/replies", () => {
  const STATE = { web: { m1: { on: true, at: 1, by: "owner" } }, telegram: null, ready: true, why: null };
  async function getReplies(o: SendOpts = {}) {
    const req = new Request(`http://127.0.0.1:${PORT}/api/voice/replies`, { headers: { "x-cm-token": SESSION, ...o.headers } });
    if (o.agent) markActor(req, "manager:abc");
    const res = (await mod.read(db, new URL(req.url), req, { readOnly: false, token: SESSION }, PORT))!;
    return { status: res.status, body: (await res.json()) as any };
  }

  test("GET answers the host state; a stopped or older host gives state null", async () => {
    reply = () => STATE;
    expect((await getReplies()).body).toEqual({ state: STATE });
    expect(calls.map((c) => c.verb)).toEqual(["voice.replies"]);
    reply = () => { throw new HostCallError('unknown verb "voice.replies"', 400); };
    expect((await getReplies()).body).toEqual({ state: null, hostOld: true });
    reply = () => { throw new HostDownError("down"); };
    expect((await getReplies()).body).toEqual({ state: null, hostDown: true });
  });

  test("PUT sends the owner's switch to the host", async () => {
    reply = () => STATE;
    const r = await send("PUT", "/api/voice/replies", { scope: "web", managerId: "m1", on: false });
    expect(r).toEqual({ status: 200, body: { state: STATE } });
    expect(calls.at(-1)).toMatchObject({ verb: "voice.replies", args: { scope: "web", on: false, by: "owner", managerId: "m1" } });
    await send("PUT", "/api/voice/replies", { scope: "telegram", on: true });
    expect(calls.at(-1)?.args).toEqual({ scope: "telegram", on: true, by: "owner" });
  });

  test("PUT checks the body and says update on an older host", async () => {
    expect((await send("PUT", "/api/voice/replies", { scope: "x", on: true })).status).toBe(400);
    expect((await send("PUT", "/api/voice/replies", { scope: "web", on: true })).status).toBe(400);
    expect((await send("PUT", "/api/voice/replies", { scope: "web", managerId: "m1", on: "yes" })).status).toBe(400);
    expect(calls).toEqual([]);
    reply = () => { throw new HostCallError('unknown verb "voice.replies"', 400); };
    expect((await send("PUT", "/api/voice/replies", { scope: "web", managerId: "m1", on: false })).status).toBe(503);
  });

  test("an agent gets 409 and a remote browser is refused, before the host is asked", async () => {
    expect((await send("PUT", "/api/voice/replies", { scope: "web", managerId: "m1", on: true }, { agent: true })).status).toBe(409);
    expect((await getReplies({ agent: true })).status).toBe(409);
    expect((await getReplies({ headers: { "x-forwarded-for": "10.0.0.9" } })).status).toBe(403);
    expect((await send("PUT", "/api/voice/replies", { scope: "web", managerId: "m1", on: true }, { headers: { "x-forwarded-for": "10.0.0.9" } })).status).toBe(403);
    expect(calls).toEqual([]);
  });
});
