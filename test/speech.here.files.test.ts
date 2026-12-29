import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Config } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { makeSpeechModule } from "../src/server/speech.api.ts";
import { makeSpeechModelsModule } from "../src/server/speech.models.api.ts";
import type { FetchState } from "../src/speech/local/local.files.ts";
import { LOCAL_BASE } from "../src/speech/local/local.here.ts";
import type { LocalSet } from "../src/speech/local/local.pins.ts";
import { createLocalFiles, type LocalFiles } from "../src/speech/local/local.ready.ts";
import { SpeechHealth } from "../src/speech/speech.health.ts";
import { transcribe } from "../src/speech/speech.listen.ts";
import type { MacVoice } from "../src/speech/speech.mac.ts";
import { FilesComing, speakChain } from "../src/speech/speech.speak.ts";
import type { UsageRow } from "../src/speech/speech.types.ts";
import { speechView } from "../src/speech/speech.view.ts";
import { WAV } from "./fixtures/speech/engine.fixture.ts";
import { useTempHome } from "./test.home.ts";

// "This computer" while its files are not here: the call waits, or says they are coming. Disk, download and engine are made up.

useTempHome();
const MAC = new Uint8Array([9]);
const COMING: FetchState = { state: "fetching", done: 41_000_000, total: 129_000_000 };
const LISTENING = "This computer is fetching its listening files: 41 of 129 MB done. Try again in a moment.";
const SPEAKING = "This computer is fetching its speaking files: 41 of 129 MB done. Try again in a moment.";

/** The sets on the disk, and those a download was started for. */
let disk: Set<LocalSet>;
let started: LocalSet[];
let state: FetchState;
let files: LocalFiles;
let calls: number;
let rows: UsageRow[];
let health: SpeechHealth;
let status: number;
/** What the engine does before it answers (it may fetch its files itself). */
let engine: () => void;

const net = (async (url: string, init: RequestInit = {}) => {
  if (!url.startsWith(LOCAL_BASE)) throw new Error(`a request left this computer: ${url}`);
  calls++;
  engine();
  if (status !== 200) return new Response("no", { status });
  return init.body instanceof FormData ? Response.json({ text: "halo dunia", duration: 4 }) : new Response(WAV);
}) as unknown as typeof fetch;

const listen = (lang = "id") => transcribe(new Uint8Array([1]), "audio/ogg", { seconds: 4 }, { lang, health, files, fetch: net, usage: (r) => void rows.push(r) });
const chain = (builtIn: MacVoice | null = null) => speakChain({ health, files, builtIn, usage: (r) => void rows.push(r) });
const speak = (c: ReturnType<typeof chain>) => c.speak({ voice: "F1", lang: "id" }, "Halo.", { fetch: net });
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
  calls = 0;
  rows = [];
  status = 200;
  engine = () => {};
  health = new SpeechHealth();
});
afterEach(() => void (process.env.CM_LOCAL_SPEECH = "off"));

describe("listening", () => {
  test("the call waits for the engine, which answers when the files are here", async () => {
    engine = () => void disk.add("listen");
    expect(await listen()).toMatchObject({ text: "halo dunia", via: "local", notice: null });
    expect(rows).toMatchObject([{ id: "local", ok: true }]);
  });

  test("they take too long: one plain sentence, nothing is held against this computer, the next call works", async () => {
    status = 503;
    for (let i = 0; i < 3; i++) expect(await listen()).toEqual({ why: LISTENING, notice: null, filesComing: true });
    expect(rows).toEqual([]);
    expect(health.view("local", null).until).toBeNull();
    status = 200;
    disk.add("listen");
    expect(await listen()).toMatchObject({ via: "local", notice: null });
  });

  test("the fetch failed: the reason", async () => {
    state = { state: "failed", done: 0, total: 1, why: "Less than 1 GB is free." };
    status = 503;
    expect(await listen()).toMatchObject({ why: "This computer can't listen yet. Less than 1 GB is free.", notice: null });
  });

  test("with the files here a 503 is a failure as before", async () => {
    disk.add("listen");
    status = 503;
    expect(await listen()).not.toHaveProperty("filesComing");
    expect(rows).toMatchObject([{ id: "local", ok: false, cls: "server" }]);
  });

  test("twenty dictations at once are one download", async () => {
    status = 503;
    await Promise.all(Array.from({ length: 20 }, () => listen()));
    expect(started).toEqual(["listen"]);
  });

  test("the first Indonesian or Malay words heard here fetch the English model, English ones nothing more", async () => {
    disk.add("listen").add("listen-en");
    await listen("en");
    expect(started).toEqual([]);
    disk.delete("listen-en");
    await listen("ms");
    await listen("id");
    expect(started).toEqual(["listen-en"]);
  });
});

describe("speaking", () => {
  test("the Mac's voice speaks meanwhile when it has the language; without the language this computer is waited for", async () => {
    const mac = chain(macVoice());
    expect([...(await speak(mac))]).toEqual([...MAC]);
    expect([calls, started, mac.notice(), rows]).toEqual([0, ["speak"], null, []]);
    expect([...(await speak(chain(macVoice(true))))]).toEqual([...WAV]);
    expect(calls).toBe(1);
  });

  test("no other voice: it waits; when that takes too long one plain sentence and no failure", async () => {
    const c = chain();
    status = 503;
    for (let i = 0; i < 3; i++) {
      const err = await speak(c).then(() => null, (e: unknown) => e);
      expect(err).toBeInstanceOf(FilesComing);
      expect((err as Error).message).toBe(SPEAKING);
    }
    expect([rows, c.notice(), health.view("local", null).until]).toEqual([[], null, null]);
    status = 200;
    expect([...(await speak(c))]).toEqual([...WAV]);
  });

  test("the fetch failed: the reason", async () => {
    state = { state: "failed", done: 0, total: 1, why: "The internet is not reachable." };
    status = 503;
    await expect(speak(chain())).rejects.toThrow("This computer can't speak yet. The internet is not reachable.");
  });
});

describe("the page", () => {
  const PORT = 5757;
  const SESSION = "s".repeat(64); // test-only dashboard token
  const session = { readOnly: false, token: SESSION };
  const headers = { origin: `http://127.0.0.1:${PORT}`, "x-cm-token": SESSION, "content-type": "application/json" };
  const cfg = { ownerLanguage: "Indonesian" } as unknown as Config;
  const deps = () => ({
    builtIn: null, vault: { read: async () => null, remove: async () => false }, config: async () => cfg, rows: async () => [], usage: async (r: UsageRow) => void rows.push(r), health, fetch: net, files,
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

  test("the view says how far each role's files are, and starts nothing", () => {
    const asked: string[] = [];
    const spy: LocalFiles = { ...files, state: (role, lang) => (asked.push(`${role} ${lang}`), COMING), fetch: () => { throw new Error("the view starts nothing"); } };
    const v = speechView({ ownerLanguage: "English" } as unknown as Config, [], Date.now(), spy);
    expect(v.providers.map((p) => [p.id, p.files])).toEqual([["local", { listen: COMING, speak: COMING }]]);
    expect(asked).toEqual(["listen en", "speak en"]);
  });

  test("looking never starts a download", async () => {
    const page = await send(makeSpeechModule(deps()), "/api/speech");
    expect(page.body.providers).toMatchObject([{ id: "local", status: "ready", files: { listen: COMING, speak: COMING } }]);
    for (const role of ["speak", "listen"]) await send(makeSpeechModelsModule(deps()), `/api/speech/models?role=${role}`);
    expect([started, calls]).toEqual([[], 0]);
  });

  test("the mic and a try of each role say the same plain sentence, without a mark", async () => {
    status = 503;
    const audio = { method: "POST", body: new Uint8Array([1]), headers: { ...headers, "content-type": "audio/ogg" } };
    expect(await send(makeSpeechModule(deps()), "/api/speech/transcribe", audio)).toEqual({ status: 422, body: { error: LISTENING, notice: null, code: "failed" } });
    expect(await send(makeSpeechModelsModule(deps()), "/api/speech/try/listen", audio)).toEqual({ status: 422, body: { error: LISTENING, code: "failed" } });
    const text = { method: "POST", body: JSON.stringify({ voice: "F1", text: "Halo." }) };
    expect(await send(makeSpeechModelsModule(deps()), "/api/speech/try/speak", text)).toEqual({ status: 422, body: { error: SPEAKING, code: "failed" } });
    expect(rows).toEqual([]);
  });
});
