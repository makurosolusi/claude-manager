import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Config } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { makeSpeechModule } from "../src/server/speech.api.ts";
import { makeSpeechModelsModule } from "../src/server/speech.models.api.ts";
import type { FetchState } from "../src/speech/local/local.files.ts";
import { LOCAL_BASE } from "../src/speech/local/local.here.ts";
import { createLocalFiles, type LocalFiles } from "../src/speech/local/local.ready.ts";
import type { LocalSet } from "../src/speech/local/local.pins.ts";
import { NO_KEY } from "../src/speech/speech.catalog.ts";
import { SpeechHealth } from "../src/speech/speech.health.ts";
import { transcribe } from "../src/speech/speech.listen.ts";
import type { MacVoice } from "../src/speech/speech.mac.ts";
import { probeProvider } from "../src/speech/speech.probe.ts";
import { FilesComing, speakChain } from "../src/speech/speech.speak.ts";
import type { SpeechProviderId, UsageRow } from "../src/speech/speech.types.ts";
import { speechView } from "../src/speech/speech.view.ts";
import { useTempHome } from "./test.home.ts";

// "This computer" while its files are not here: somebody else does the work, or the call waits. Disk, download, engine and providers are made up.

useTempHome();
const OTHERS = { openrouter: "http://127.0.0.1:9/or", openai: "http://127.0.0.1:9/oa", server: "http://127.0.0.1:9/own" };
const WAV = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2]);
const MAC = new Uint8Array([9]);
const COMING: FetchState = { state: "fetching", done: 41_000_000, total: 129_000_000 };
const LISTENING = "This computer is fetching its listening files: 41 of 129 MB done. Try again in a moment.";
const SPEAKING = "This computer is fetching its speaking files: 41 of 129 MB done. Try again in a moment.";

/** The sets on the disk, and those a download was started for. */
let disk: Set<LocalSet>;
let started: LocalSet[];
let state: FetchState;
let files: LocalFiles;
let calls: string[];
let rows: UsageRow[];
let health: SpeechHealth;
let status: Record<string, number>;
/** What the engine does before it answers (it may fetch its files itself). */
let engine: () => void;

const net = (async (url: string, init: RequestInit = {}) => {
  const id = url.startsWith(LOCAL_BASE) ? "local" : Object.entries(OTHERS).find(([, b]) => url.startsWith(b))![0];
  if (init.method !== "POST") return Response.json({ data: [] });
  calls.push(id);
  if (id === "local") engine();
  if (status[id]) return new Response("no", { status: status[id] });
  return init.body instanceof FormData ? Response.json({ text: "halo dunia", duration: 4 }) : new Response(WAV);
}) as unknown as typeof fetch;

const listen = (order: SpeechProviderId[], lang = "id") =>
  transcribe(new Uint8Array([1]), "audio/ogg", { seconds: 4 }, {
    order, key: (id) => (id === "local" ? NO_KEY : "k"), lang, health, files, base: OTHERS, fetch: net, usage: (r) => void rows.push(r),
    ...(order.includes("openrouter") ? { model: async (id) => (id === "local" ? { model: "tinyasr-id-ms", price: null, lang } : { model: "whisper", price: null }) } : {}),
  });
const chain = (order: SpeechProviderId[], builtIn: MacVoice | null = null) =>
  speakChain({
    order: () => order, key: async (id) => (id === "local" ? NO_KEY : "k"), base: OTHERS, health, files, builtIn, usage: (r) => void rows.push(r),
    pick: async (id) => (id === "local" ? { model: "supertonic-3", voice: "F1" } : { model: "tts", voice: "nova" }),
  });
const speak = (c: ReturnType<typeof chain>) => c.speak({ baseUrl: "", model: "", voice: "F1", lang: "id", token: "" }, "Halo.", { fetch: net });
const macVoice = (lacks = false): MacVoice => ({ speak: async () => MAC, lacks: async () => lacks });

beforeEach(() => {
  process.env.CM_LOCAL_SPEECH = "on";
  disk = new Set();
  started = [];
  state = COMING;
  files = createLocalFiles({
    readyFiles: (set) => (disk.has(set) ? {} : null),
    // on its way until the test puts it on the disk; a failed one is over
    ensureFiles: (set) => (started.push(set), state.state === "failed" ? Promise.reject(new Error(state.why)) : new Promise(() => {})),
    fetchState: () => state,
  });
  calls = [];
  rows = [];
  status = {};
  engine = () => {};
  health = new SpeechHealth();
});
afterEach(() => void (process.env.CM_LOCAL_SPEECH = "off"));

describe("listening", () => {
  test("somebody else has a key: he answers at once and silently, the files start to come, and the next call after them is heard here", async () => {
    expect(await listen(["local", "openrouter"])).toMatchObject({ text: "halo dunia", via: "openrouter", notice: null });
    expect([calls, started]).toEqual([["openrouter"], ["listen"]]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).not.toHaveProperty("fallback");
    disk.add("listen");
    expect(await listen(["local", "openrouter"])).toMatchObject({ via: "local", notice: null });
  });

  test("nobody else: the call waits for the engine, which answers when the files are here", async () => {
    engine = () => void disk.add("listen");
    expect(await listen(["local"])).toMatchObject({ text: "halo dunia", via: "local", notice: null });
    expect(rows).toMatchObject([{ id: "local", ok: true }]);
  });

  test("they take too long: one plain sentence, nothing is held against this computer, the next call works", async () => {
    status = { local: 503 };
    for (let i = 0; i < 3; i++) expect(await listen(["local"])).toEqual({ why: LISTENING, notice: null, filesComing: true });
    expect(rows).toEqual([]);
    expect(health.view("local", null).until).toBeNull();
    status = {};
    disk.add("listen");
    expect(await listen(["local"])).toMatchObject({ via: "local", notice: null });
  });

  test("the fetch failed: the reason when nobody else can, silence when somebody can", async () => {
    state = { state: "failed", done: 0, total: 1, why: "Less than 1 GB is free." };
    status = { local: 503 };
    expect(await listen(["local"])).toMatchObject({ why: "This computer can't listen yet. Less than 1 GB is free.", notice: null });
    expect(await listen(["local", "openrouter"])).toMatchObject({ via: "openrouter", notice: null });
  });

  test("the others fail: this computer is asked last instead of giving up", async () => {
    status = { openrouter: 500 };
    engine = () => void disk.add("listen");
    expect(await listen(["local", "openrouter"])).toMatchObject({ via: "local" });
    expect(calls).toEqual(["openrouter", "local"]);
  });

  test("another first choice that answers fetches nothing", async () => {
    expect(await listen(["openrouter", "local"])).toMatchObject({ via: "openrouter" });
    expect(started).toEqual([]);
  });

  test("with the files here a 503 is a failure as before", async () => {
    disk.add("listen");
    status = { local: 503 };
    expect(await listen(["local"])).not.toHaveProperty("filesComing");
    expect(rows).toMatchObject([{ id: "local", ok: false, cls: "server" }]);
  });

  test("twenty dictations at once are one download", async () => {
    await Promise.all(Array.from({ length: 20 }, () => listen(["local", "openrouter"])));
    expect(started).toEqual(["listen"]);
  });

  test("the first Indonesian or Malay words heard here fetch the English model, English ones nothing more", async () => {
    disk.add("listen").add("listen-en");
    await listen(["local"], "en");
    expect(started).toEqual([]);
    disk.delete("listen-en");
    await listen(["local"], "ms");
    await listen(["local"], "id");
    expect(started).toEqual(["listen-en"]);
  });
});

describe("speaking", () => {
  test("somebody else speaks silently meanwhile, then this computer", async () => {
    const c = chain(["local", "openrouter"]);
    expect([...(await speak(c))]).toEqual([...WAV]);
    expect([calls, started, c.notice()]).toEqual([["openrouter"], ["speak"], null]);
    expect(rows[0]).not.toHaveProperty("fallback");
    disk.add("speak");
    await speak(c);
    expect(calls).toEqual(["openrouter", "local"]);
  });

  test("the Mac's voice speaks meanwhile when it has the language; without the language this computer is waited for", async () => {
    const mac = chain(["local"], macVoice());
    expect([...(await speak(mac))]).toEqual([...MAC]);
    expect([calls, started, mac.notice(), rows]).toEqual([[], ["speak"], null, []]);
    expect([...(await speak(chain(["local"], macVoice(true))))]).toEqual([...WAV]);
    expect(calls).toEqual(["local"]);
  });

  test("nobody else: it waits; when that takes too long one plain sentence and no failure", async () => {
    const c = chain(["local"]);
    status = { local: 503 };
    for (let i = 0; i < 3; i++) {
      const err = await speak(c).then(() => null, (e: unknown) => e);
      expect(err).toBeInstanceOf(FilesComing);
      expect((err as Error).message).toBe(SPEAKING);
    }
    expect([rows, c.notice(), health.view("local", null).until]).toEqual([[], null, null]);
    status = {};
    expect([...(await speak(c))]).toEqual([...WAV]);
  });

  test("the fetch failed and nobody else can: the reason", async () => {
    state = { state: "failed", done: 0, total: 1, why: "The internet is not reachable." };
    status = { local: 503 };
    await expect(speak(chain(["local"]))).rejects.toThrow("This computer can't speak yet. The internet is not reachable.");
  });

  test("alone at the month's limit: only this computer, and only with its files here", async () => {
    const here = (c: ReturnType<typeof chain>) => c.speakHere({ baseUrl: "", model: "", voice: "F1", lang: "id", token: "" }, "Halo.", { fetch: net });
    expect(await here(chain(["openrouter", "local"]))).toBeNull();
    expect([calls, started]).toEqual([[], ["speak"]]);
    disk.add("speak");
    expect([...(await here(chain(["openrouter", "local"])))!]).toEqual([...WAV]);
    expect(calls).toEqual(["local"]);
    expect(await here(chain(["openrouter"]))).toBeNull(); // not in the owner's list
  });
});

describe("the page", () => {
  const PORT = 5757;
  const SESSION = "s".repeat(64); // test-only dashboard token
  const session = { readOnly: false, token: SESSION };
  const headers = { origin: `http://127.0.0.1:${PORT}`, "x-cm-token": SESSION, "content-type": "application/json" };
  const cfg = { ownerLanguage: "Indonesian" } as unknown as Config;
  const deps = () => ({
    builtIn: null, vault: { read: async () => null, put: async () => undefined, remove: async () => false }, config: async () => cfg, write: async () => undefined,
    rows: async () => [], usage: async (r: UsageRow) => void rows.push(r), health, base: OTHERS, fetch: net, files,
  });
  let db: Database;
  beforeEach(() => void (db = openDb()));
  afterEach(() => db.close());
  const send = async (mod: ReturnType<typeof makeSpeechModule>, path: string, init: RequestInit = {}) => {
    const req = new Request(`http://127.0.0.1:${PORT}${path}`, { headers, ...init });
    const url = new URL(req.url);
    const res = req.method === "GET" ? await mod.read(db, url, req, session, PORT) : await mod.write(req, db, url.pathname, session, PORT);
    return { status: res!.status, body: (await res!.json()) as any };
  };

  test("the view says how far each role's files are; nobody else has any", () => {
    const asked: string[] = [];
    const spy: LocalFiles = { ...files, state: (role, lang) => (asked.push(`${role} ${lang}`), COMING), fetch: () => { throw new Error("the view starts nothing"); } };
    const v = speechView({ ownerLanguage: "English" } as unknown as Config, () => null, [], Date.now(), false, spy);
    expect(v.providers.map((p) => [p.id, p.files])).toEqual([["local", { listen: COMING, speak: COMING }], ["openai", undefined], ["openrouter", undefined], ["server", undefined]]);
    expect(asked).toEqual(["listen en", "speak en"]);
  });

  test("looking never starts a download", async () => {
    const page = await send(makeSpeechModule(deps()), "/api/speech");
    expect(page.body.providers.find((p: { id: string }) => p.id === "local")).toMatchObject({ status: "ready", files: { listen: COMING, speak: COMING } });
    await send(makeSpeechModule(deps()), "/api/speech/check", { method: "POST", body: "{}" });
    await send(makeSpeechModelsModule(deps()), "/api/speech/models?role=speak");
    await send(makeSpeechModelsModule(deps()), "/api/speech/models?role=listen");
    expect([started, calls]).toEqual([[], []]);
  });

  test("the mic, a try of each role and the connection test say the same plain sentence, without a mark", async () => {
    status = { local: 503 };
    const audio = { method: "POST", body: new Uint8Array([1]), headers: { ...headers, "content-type": "audio/ogg" } };
    expect(await send(makeSpeechModule(deps()), "/api/speech/transcribe", audio)).toEqual({ status: 422, body: { error: LISTENING, notice: null, code: "failed" } });
    expect(await send(makeSpeechModelsModule(deps()), "/api/speech/try/listen?id=local&model=tinyasr-id-ms", audio)).toEqual({ status: 422, body: { error: LISTENING, code: "failed" } });
    const text = { method: "POST", body: JSON.stringify({ id: "local", model: "supertonic-3", voice: "F1", text: "Halo." }) };
    expect(await send(makeSpeechModelsModule(deps()), "/api/speech/try/speak", text)).toEqual({ status: 422, body: { error: SPEAKING, code: "failed" } });
    expect(await probeProvider("local", { config: cfg, key: () => null, fetch: net, files })).toMatchObject({ ok: false, reason: SPEAKING });
    expect(rows).toEqual([]);
  });
});
