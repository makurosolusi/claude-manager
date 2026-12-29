import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { CliError } from "../src/cli.error.ts";
import { runConfig } from "../src/commands/config.command.ts";
import { type Config, loadConfig, saveConfig } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { appendPart, finishRecording, readRecording, stagePart, startRecording } from "../src/notes/notes.rec.store.ts";
import { writeText } from "../src/notes/notes.rec.text.ts";
import { REC_START_FREE_BYTES } from "../src/notes/notes.rec.types.ts";
import { markActor } from "../src/server/access.guard.ts";
import type { ApiModule } from "../src/server/api.routes.ts";
import { AGENT_REFUSED, makeSpeechModule } from "../src/server/speech.api.ts";
import { makeSpeechModelsModule } from "../src/server/speech.models.api.ts";
import { makeSpeechUsageModule } from "../src/server/speech.usage.api.ts";
import { makeVoiceModule } from "../src/server/voice.api.ts";
import { createLocalFiles } from "../src/speech/local/local.ready.ts";
import { speechSettings } from "../src/speech/speech.config.ts";
import { SpeechHealth } from "../src/speech/speech.health.ts";
import { SAY } from "../src/speech/speech.listen.ts";
import type { UsageRow } from "../src/speech/speech.types.ts";
import { speechView } from "../src/speech/speech.view.ts";
import { hostTranscriber } from "../src/telegram/telegram.listen.ts";
import { voiceSettings } from "../src/voice/voice.config.ts";
import { startVoice } from "../src/voice/voice.host.ts";
import { fakeEngine, fakeFiles, OLD_VAULT, oldConfig } from "./fixtures/speech/engine.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Nothing anyone says or hears leaves this computer, on an install that has every old setting and every old key saved. Every road
// ends in `net`, also the ones that would call the global fetch: it throws for, and writes down, each address that is not the engine here.

useTempHome();
const PORT = 5757;
const SESSION = "s".repeat(64); // test-only dashboard token
const session = { readOnly: false, token: SESSION };
const NOTE = "0a1b2c3d4e5f";

let net: ReturnType<typeof fakeEngine>;
let files: ReturnType<typeof fakeFiles>;
let vault: Map<string, string>;
let cfg: Config;
let rows: UsageRow[];
let db: Database;
const realFetch = globalThis.fetch;

beforeEach(async () => {
  process.env.CM_LOCAL_SPEECH = "on";
  net = fakeEngine();
  globalThis.fetch = net.fetch;
  files = fakeFiles();
  vault = new Map(Object.entries(OLD_VAULT));
  cfg = oldConfig();
  rows = [];
  db = openDb();
  await saveConfig({ ...(await loadConfig()), ...cfg });
});
afterEach(() => {
  process.env.CM_LOCAL_SPEECH = "off";
  globalThis.fetch = realFetch;
  db.close();
});

const deps = () => ({
  vault: { read: async (n: string) => vault.get(n) ?? null, remove: async (n: string) => vault.delete(n) },
  config: async () => cfg, rows: async () => rows, usage: async (r: UsageRow) => void rows.push(r), health: new SpeechHealth(), builtIn: null, files, fetch: net.fetch,
});
async function call(mod: ApiModule, method: string, path: string, body?: unknown, o: { agent?: boolean; away?: boolean } = {}) {
  const audio = body instanceof Uint8Array;
  const headers = { origin: `http://127.0.0.1:${PORT}`, "x-cm-token": SESSION, "content-type": audio ? "audio/webm" : "application/json", ...(o.away ? { "x-forwarded-for": "10.0.0.9" } : {}) };
  const req = new Request(`http://127.0.0.1:${PORT}${path}`, { method, headers, ...(method === "GET" || body === undefined ? {} : { body: audio ? new Uint8Array(body) : JSON.stringify(body) }) });
  if (o.agent) markActor(req, "manager:abc");
  const url = new URL(req.url);
  const res = method === "GET" ? await mod.read(db, url, req, session, PORT) : await mod.write(req, db, url.pathname, session, PORT);
  return { status: res!.status, body: (await res!.json()) as any };
}
const AUDIO = new Uint8Array([1, 2, 3]);
/** The host's voice with the owner's own settings; a failed call is tried a second time at once. */
const host = () => startVoice({
  settings: () => voiceSettings(cfg), token: async () => "", lang: () => "id", quiet: () => false, telegram: { ownerActiveAt: () => null }, toBrowser: () => {}, nameOf: () => "Mgr", isChat: () => true,
  notice: () => {}, withdraw: () => {}, log: () => {}, claudeBin: "claude", model: "haiku", volume: () => 0.5, timing: { retryMs: 0, urgentMs: 3_600_000, batchMs: 3_600_000 }, fetch: net.fetch,
  run: async () => ({ code: 0, stdout: JSON.stringify({ structured_output: { speech: "Satu kabar." }, total_cost_usd: 0 }), stderr: "" }),
  probe: async () => ({ hidIdleMs: 1_800_000, locked: false, mediaAwake: false }), play: async () => {}, canPlay: () => true, secrets: async () => [], speech: { usage: (r) => void rows.push(r), files, builtIn: null },
});

describe("every road ends at this computer, whatever is saved", () => {
  /** All calls went to the engine here, nothing was asked of anyone else, and no old key went or was lost. */
  const onlyHere = (paths: string[]) => {
    expect(net.outside).toEqual([]);
    expect(net.calls.map((c) => c.path)).toEqual(paths);
    expect(Object.fromEntries(vault)).toEqual(OLD_VAULT);
  };

  test("the order is this computer alone, for both roles", () => expect(speechSettings(cfg)).toEqual({ listen: ["local"], speak: ["local"], auto: true }));

  test("the mic", async () => {
    const r = await call(makeSpeechModule(deps()), "POST", "/api/speech/transcribe", AUDIO);
    expect(r).toMatchObject({ status: 200, body: { text: "halo dunia", via: "local" } });
    expect(net.calls).toEqual([{ path: "/audio/transcriptions", model: "tinyasr-id-ms", lang: "id" }]);
    onlyHere(["/audio/transcriptions"]);
  });

  test("a try of listening and speaking, and the preview of a voice", async () => {
    const mod = makeSpeechModelsModule({ ...deps(), now: (() => { let t = 0; return () => (t += 60_000); })() });
    expect((await call(mod, "POST", "/api/speech/try/listen?id=openai&model=whisper-1", AUDIO)).status).toBe(200);
    for (const [path, body] of [["/api/speech/try/speak", { id: "openrouter", model: "x", voice: "M2", text: "Halo." }], ["/api/speech/preview", { id: "openai", model: "tts-1", voice: "F2" }]] as const) {
      const url = `http://127.0.0.1:${PORT}${path}`;
      const req = new Request(url, { method: "POST", headers: { origin: `http://127.0.0.1:${PORT}`, "x-cm-token": SESSION, "content-type": "application/json" }, body: JSON.stringify(body) });
      expect((await mod.write(req, db, path, session, PORT)).status).toBe(200);
    }
    onlyHere(["/audio/transcriptions", "/audio/speech", "/audio/speech"]);
    expect(net.calls.slice(1)).toMatchObject([{ model: "supertonic-3", voice: "M2" }, { model: "supertonic-3", voice: "F2" }]);
  });

  test("spoken updates, the voice test, its preview and speech on request; the owner's own voice stays F3", async () => {
    const h = host();
    h.offerItem({ kind: "questions", text: "Boleh deploy?", urgent: true, dedupe: "a" });
    await h.flush();
    expect(await h.handlers["voice.test"]({ where: "here" })).toMatchObject({ ok: true });
    expect(await h.handlers["voice.preview"]({ voice: "M2" })).toMatchObject({ ok: true });
    expect(await h.makeAudio("Halo.", "id")).toHaveProperty("audio");
    expect(net.calls.map((c) => c.voice)).toEqual(["F3", "F3", "M2", "F3"]);
    onlyHere(["/audio/speech", "/audio/speech", "/audio/speech", "/audio/speech"]);
    h.dispose();
  });

  test("a voice that fails is asked again here, never elsewhere", async () => {
    net.status = 500;
    const h = host();
    expect(await h.handlers["voice.test"]({ where: "here" })).toMatchObject({ ok: false });
    expect(net.calls.length).toBeGreaterThan(1);
    onlyHere(net.calls.map(() => "/audio/speech"));
    h.dispose();
  });

  test("a voice note in Telegram, also when the engine fails", async () => {
    const hear = hostTranscriber(() => {}, { fetch: net.fetch, files });
    expect(await hear(AUDIO, "audio/ogg", { seconds: 4 })).toMatchObject({ text: "halo dunia", via: "local" });
    net.status = 500;
    expect(await hear(AUDIO, "audio/ogg", { seconds: 4 })).toHaveProperty("why");
    onlyHere(["/audio/transcriptions", "/audio/transcriptions"]);
  });

  function recorded() {
    const free = () => REC_START_FREE_BYTES * 10;
    const t = Date.now();
    startRecording({ note: NOTE, project: "_global" }, t, free);
    appendPart({ note: NOTE, seg: 1, part: 1, at: t, ms: 36_000, mime: "audio/webm;codecs=opus", staged: stagePart(Buffer.from("s1")), cut: "pause" }, () => "writing", t, free);
    finishRecording(NOTE, () => "writing", t);
  }
  const write = () => writeText(readRecording(NOTE), { config: () => cfg, health: new SpeechHealth(), usage: (r) => void rows.push(r), log: () => {}, fetch: net.fetch, files });

  test("a recorded meeting", async () => {
    recorded();
    expect(await write()).toEqual({ state: "done" });
    expect(readRecording(NOTE).segs.map((s) => s.text)).toEqual(["Halo dunia."].map(() => expect.stringMatching(/^halo dunia/i)));
    onlyHere(["/audio/transcriptions"]);
  });

  test("without an engine on this machine nothing is asked of anybody: one plain sentence, and the recording is kept", async () => {
    process.env.CM_LOCAL_SPEECH = "off";
    recorded();
    expect(await write()).toMatchObject({ state: "waiting" });
    expect(readRecording(NOTE).segs).toMatchObject([{ state: "new", tries: 0 }]);
    expect((await call(makeSpeechModule(deps()), "POST", "/api/speech/transcribe", AUDIO)).body).toEqual({ error: SAY.cantHere, notice: null, code: "failed" });
    expect(await hostTranscriber(() => {}, { fetch: net.fetch, files })(AUDIO, "audio/ogg", { seconds: 4 })).toMatchObject({ why: SAY.cantHere });
    expect(await host().makeAudio("Halo.", "id")).toHaveProperty("why");
    onlyHere([]);
  });

  test("in a language this computer can't hear (French) nothing is asked of anybody, and it still speaks", async () => {
    cfg = oldConfig({ ownerLanguage: "French" });
    expect((await call(makeSpeechModule(deps()), "POST", "/api/speech/transcribe", AUDIO)).status).toBe(422);
    onlyHere([]);
    expect(speechView(cfg, [], Date.now(), files).cant).toEqual({ listen: "language", speak: null });
  });
});

test("the view: why a machine can't, and the old keys by name only", async () => {
  const mod = makeSpeechModule(deps());
  const v = await call(mod, "GET", "/api/speech");
  expect(v.body).toMatchObject({ cant: { listen: null, speak: null }, oldKeys: [{ id: "openai", name: "OpenAI" }, { id: "openrouter", name: "OpenRouter" }, { id: "server", name: "Custom" }, { id: "groq", name: "Groq" }] });
  for (const secret of [...Object.values(OLD_VAULT), "example.invalid"]) expect(JSON.stringify(v.body)).not.toContain(secret);
  process.env.CM_LOCAL_SPEECH = "off";
  expect((await call(mod, "GET", "/api/speech")).body.cant).toEqual({ listen: "machine", speak: "machine" });
});

test("an old key goes only when the owner removes it, from this computer", async () => {
  const mod = makeSpeechModule(deps());
  expect(await call(mod, "DELETE", "/api/speech/key/openai", {}, { agent: true })).toMatchObject({ status: 409, body: { error: AGENT_REFUSED } });
  expect((await call(mod, "DELETE", "/api/speech/key/openai", {}, { away: true })).status).toBe(403);
  expect((await call(mod, "DELETE", "/api/speech/key/local", {})).status).toBe(404);
  expect((await call(mod, "DELETE", "/api/speech/key/telegram", {})).status).toBe(404);
  expect(vault.size).toBe(4);
  for (const id of ["openai", "openrouter", "server", "groq"]) expect((await call(mod, "DELETE", `/api/speech/key/${id}`, {})).body).toEqual({ removed: true });
  expect([...vault.keys()]).toEqual([]);
  expect((await call(mod, "GET", "/api/speech")).body.oldKeys).toEqual([]);
});

describe("the settings that are gone", () => {
  const run = async (...args: string[]) => {
    const out: string[] = [];
    const code = await runConfig(args, { out: (t) => void out.push(t), env: {} }).catch((err) => {
      if (!(err instanceof CliError)) throw err;
      return out.push(err.message), err.exitCode;
    });
    return { code, text: out.join("\n") };
  };

  test.each([["speech.primary.listen", "openai"], ["speech.live", "openai"], ["voice.baseUrl", "https://x.example.invalid/v1"], ["speech.customOpen", "true"]])("config set %s says so and changes nothing", async (key, value) => {
    const before = JSON.stringify(await loadConfig());
    expect(await run("set", key, value)).toEqual({ code: 2, text: `${key} is gone: this computer listens and speaks by itself, nothing to set.` });
    expect(JSON.stringify(await loadConfig())).toBe(before);
  });

  test("config list leaves them out; what is saved stays in the file and makes no error", async () => {
    const { code, text } = await run("list");
    expect(code).toBe(0);
    expect(text).toContain("speech.bargeIn");
    expect(text).not.toMatch(/speech\.(primary|live\b|listen|speak|auto|models|voices|baseUrls|customOpen|monthlyCapUsd)|voice\.(baseUrl|model)/);
    expect((await run("set", "speech.bargeIn", "false")).code).toBe(0);
    expect((await loadConfig()).speech).toMatchObject({ primary: { listen: "openrouter" }, live: "openai", bargeIn: false });
  });
});

describe("fetching the files ahead", () => {
  const RETRY_MS = 10 * 60_000;
  function rig(fails = false) {
    const r = { started: [] as string[], t: 1_000_000_000 };
    const local = createLocalFiles({
      readyFiles: () => null, fetchState: () => ({ state: "missing", done: 0, total: 1 }), now: () => r.t,
      ensureFiles: (set) => (r.started.push(set), fails ? Promise.reject(new Error("no internet")) : new Promise(() => {})),
    });
    return Object.assign(r, { mod: makeVoiceModule(async () => ({}), async () => {}, local) });
  }
  const seen = (mod: ApiModule, visible = true) => call(mod, "POST", "/api/voice/seen", { visible, audio: true });

  test("the first visible dashboard starts one fetch of the listening files; ten more heartbeats none", async () => {
    const r = rig();
    await seen(r.mod, false);
    expect(r.started).toEqual([]);
    for (let i = 0; i < 11; i++) expect((await seen(r.mod)).status).toBe(200);
    expect(r.started).toEqual(["listen", "listen-en"]); // two files sets, each once: the owner's language and his English sentences
  });

  test("a failed fetch is tried again after 10 minutes at the earliest", async () => {
    const r = rig(true);
    await seen(r.mod);
    await Bun.sleep(0);
    r.t += RETRY_MS - 1;
    await seen(r.mod);
    expect(r.started).toHaveLength(2);
    r.t += 1;
    await seen(r.mod);
    expect(r.started).toEqual(["listen", "listen-en", "listen", "listen-en"]);
  });

  test("spoken replies turned on fetch the speaking files, off fetch nothing; a machine without an engine never does", async () => {
    const r = rig();
    const replies = (on: boolean) => call(r.mod, "PUT", "/api/voice/replies", { scope: "web", managerId: "m1", on });
    await replies(false);
    expect(r.started).toEqual([]);
    await replies(true);
    expect(r.started).toEqual(["speak"]);
    process.env.CM_LOCAL_SPEECH = "off";
    const other = rig();
    await seen(other.mod);
    expect(other.started).toEqual([]);
  });
});

test("what OpenRouter and OpenAI cost before is still in Analytics", async () => {
  const at = new Date().toISOString();
  rows = [{ at, id: "openrouter", role: "listen", ok: true, seconds: 60, usd: 0.02 }, { at, id: "openai", role: "speak", ok: true, chars: 100, usd: 0.01 }];
  const res = await makeSpeechUsageModule(async () => rows).read(db, new URL("http://127.0.0.1/api/usage/speech?since=7d"));
  const { providers } = (await res!.json()) as { providers: { id: string; usd: number }[] };
  expect(providers.map((p) => [p.id, p.usd]).sort()).toEqual([["openai", 0.01], ["openrouter", 0.02]]);
});
