import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { openDb } from "../src/db/db.schema.ts";
import { HostCallError, HostDownError, type CallOptions } from "../src/host/host.client.ts";
import type { HostCall } from "../src/host/host.types.ts";
import { markActor } from "../src/server/access.guard.ts";
import { makeVoiceModule, VOICE_SETTING_KEYS } from "../src/server/voice.api.ts";
import { systemMacVoice } from "../src/speech/speech.mac.ts";
import { VOICE_DEFAULTS } from "../src/voice/voice.config.ts";
import { fakeFiles } from "./fixtures/speech/engine.fixture.ts";
import { useTempHome } from "./test.home.ts";

useTempHome();
const SESSION = "s".repeat(64); // test-only dashboard token
const PORT = 5757;
const STATUS = { enabled: true, token: true, route: "computer", presence: {}, lastSpokenAt: null, lastError: null, spokenThisHour: 0, voices: ["F1", "M1"] };

let db: Database;
let calls: { verb: string; args: unknown; opts?: CallOptions }[];
let writes: [string, unknown][];
let files: ReturnType<typeof fakeFiles>;
/** Without this computer's engine only the voice of a Mac can speak. */
const MAC_SPEAKS = systemMacVoice() !== null;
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
  files = fakeFiles(false);
  reply = () => STATUS;
  mod = makeVoiceModule(async (req, opts) => { calls.push({ verb: req.verb, args: req.args, opts }); return reply(req); }, async (key, value) => { writes.push([key, value]); }, files);
});
afterEach(() => {
  process.env.CM_LOCAL_SPEECH = "off";
  db.close();
});

describe("GET /api/voice", () => {
  test("answers the settings (defaults when none are saved) and the host status", async () => {
    const r = await get();
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ settings: VOICE_DEFAULTS, keySaved: true, speakReady: MAC_SPEAKS, status: STATUS });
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
    expect((await get()).body).toEqual({ settings: VOICE_DEFAULTS, keySaved: true, speakReady: MAC_SPEAKS, status: null, hostDown: true });
    reply = () => { throw new HostCallError('unknown verb "voice.status"', 400); };
    expect((await get()).body).toEqual({ settings: VOICE_DEFAULTS, keySaved: true, speakReady: MAC_SPEAKS, status: null, hostOld: true });
  });

  test("this computer's engine can speak without any key, and there is no road left to save one", async () => {
    process.env.CM_LOCAL_SPEECH = "on";
    expect((await get()).body).toMatchObject({ keySaved: true, speakReady: true });
    expect([mod.matches("/api/voice/key"), mod.isWrite("PUT", "/api/voice/key"), mod.isWrite("DELETE", "/api/voice/key")]).toEqual([false, false, false]);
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
    for (const key of ["token", "tts-token", "../telegram.enabled", "soundVolume", "__proto__", "baseUrl", "model"]) {
      const r = await send("PUT", "/api/voice/settings", { key, value: "x" });
      expect(r.status).toBe(400);
    }
    expect((await send("PUT", "/api/voice/settings", { key: "where" })).status).toBe(400);
    expect(writes).toEqual([]);
    expect(VOICE_SETTING_KEYS).toContain("voice");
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

  test("a greeting passes through to the host; an agent may not ask for one", async () => {
    reply = () => ({ ok: true, ms: 200, id: "clip-2" });
    expect((await send("POST", "/api/voice/greet", {})).body).toEqual({ ok: true, ms: 200, id: "clip-2" });
    expect(calls).toEqual([{ verb: "voice.greet", args: {}, opts: { timeoutMs: 40_000 } }]);
    expect((await send("POST", "/api/voice/greet", {}, { agent: true })).status).toBe(409);
    expect(calls).toHaveLength(1);
    reply = () => { throw new HostCallError('unknown verb "voice.greet"', 400); };
    expect((await send("POST", "/api/voice/greet", {})).status).toBe(503);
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

describe("POST /api/voice/read", () => {
  const parts = [{ id: "a", text: "Halo." }, { id: "b", text: "" }];
  const read = (body: unknown, o: SendOpts = {}) => send("POST", "/api/voice/read", body, o);

  test("passes the parts to the host, answers what it says and fetches the speaking files", async () => {
    process.env.CM_LOCAL_SPEECH = "on";
    reply = () => ({ spoken: false, where: null, why: "the voice is not running" });
    const r = await read({ managerId: "m1", parts });
    expect(r).toEqual({ status: 200, body: { spoken: false, where: null, why: "the voice is not running" } });
    expect(calls).toMatchObject([{ verb: "voice.read", args: { managerId: "m1", parts } }]);
    expect(files.asked.some((a) => a.startsWith("speak "))).toBe(true);
  });

  test("a long answer in characters of several bytes is not refused for its size", async () => {
    reply = () => ({ spoken: true, where: "browser" });
    expect((await read({ managerId: "m1", parts: [{ id: "a", text: "語".repeat(300_000) }] })).status).toBe(200);
  });

  test("an answer of 1,000 messages is taken", async () => {
    reply = () => ({ spoken: true, where: "browser" });
    const many = Array.from({ length: 1_000 }, (_, i) => ({ id: crypto.randomUUID(), text: `Bagian ${i}. ` }));
    expect((await read({ managerId: "m1", parts: many })).status).toBe(200);
  });

  test("a bad request gets 400 with a reason and the host is not asked", async () => {
    const bad: unknown[] = [
      { parts },
      { managerId: "m1" },
      { managerId: "m1", parts: [] },
      { managerId: "m1", parts: [{ id: "a", text: " " }] },
      { managerId: "m1", parts: [{ text: "Halo." }] },
      { managerId: "m1", parts: [{ id: "a" }] },
      { managerId: "m1", parts: Array.from({ length: 1_001 }, (_, i) => ({ id: `p${i}`, text: "x" })) },
      { managerId: "m1", parts: [{ id: "a", text: "x".repeat(150_001) }, { id: "b", text: "x".repeat(150_000) }] },
    ];
    for (const body of bad) {
      const r = await read(body);
      expect([r.status, typeof r.body.error]).toEqual([400, "string"]);
    }
    expect(calls).toEqual([]);
  });

  test("a host that is down or too old gives 503; an agent gets 409", async () => {
    reply = () => { throw new HostDownError("down"); };
    expect((await read({ managerId: "m1", parts })).status).toBe(503);
    reply = () => { throw new HostCallError('unknown verb "voice.read"', 400); };
    const old = await read({ managerId: "m1", parts });
    expect([old.status, old.body.error]).toEqual([503, "Manager voice starts after the next update"]);
    calls = [];
    expect((await read({ managerId: "m1", parts }, { agent: true })).status).toBe(409);
    expect(calls).toEqual([]);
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

  test("PUT passes soft on with off only; anything but a boolean is refused", async () => {
    reply = () => STATE;
    const put = (on: boolean, soft: unknown) => send("PUT", "/api/voice/replies", { scope: "web", managerId: "m1", on, soft });
    await put(false, true);
    expect(calls.at(-1)?.args).toEqual({ scope: "web", on: false, by: "owner", managerId: "m1", soft: true });
    await put(true, true);
    expect(calls.at(-1)?.args).toEqual({ scope: "web", on: true, by: "owner", managerId: "m1" });
    const before = calls.length;
    for (const bad of ["yes", 1, null]) expect((await put(false, bad)).status).toBe(400);
    expect(calls).toHaveLength(before);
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
