import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Config } from "../src/config/config.store.ts";
import { openDb } from "../src/db/db.schema.ts";
import { speakPickOf } from "../src/host/host.voice.ts";
import { makeSpeechModule } from "../src/server/speech.api.ts";
import { LOCAL_BASE, localHere } from "../src/speech/local/local.here.ts";
import { localSupported } from "../src/speech/local/local.pins.ts";
import type { LocalFiles } from "../src/speech/local/local.ready.ts";
import { LOCAL_BASE as RUN_BASE } from "../src/speech/local/local.run.ts";
import { providerIds } from "../src/speech/speech.catalog.ts";
import { speechSettings } from "../src/speech/speech.config.ts";
import { SpeechHealth } from "../src/speech/speech.health.ts";
import { providerKey } from "../src/speech/speech.keys.ts";
import { SAY, transcribe } from "../src/speech/speech.listen.ts";
import { speakChain } from "../src/speech/speech.speak.ts";
import type { SpeechProviderId, UsageRow } from "../src/speech/speech.types.ts";
import { speechView } from "../src/speech/speech.view.ts";
import { LISTEN_TOTAL_MS, listenModelOf, listenTotalMs } from "../src/telegram/telegram.listen.ts";
import { voiceSettings } from "../src/voice/voice.config.ts";
import { useTempHome } from "./test.home.ts";

// "This computer" as a speech provider, through the app's own order, keys and models. Every request ends in `net`: no engine, no download.
// Its files are here; what happens while they are not is in speech.here.files.test.ts.
const files: LocalFiles = { here: () => true, fetch: () => undefined, state: () => ({ state: "ready", done: 1, total: 1 }) };

useTempHome();
const SESSION = "s".repeat(64); // test-only dashboard token
const PORT = 5757;
const OR_KEY = { "speech-key-openrouter": "o".repeat(24) }; // test-only
const OTHERS = { openrouter: "http://127.0.0.1:9/or", openai: "http://127.0.0.1:9/oa", server: "http://127.0.0.1:9/own" };
const WAV = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2]);
const OR_SPEECH = await Bun.file(`${import.meta.dir}/fixtures/speech/or.speech.json`).json();
const OR_PRICED = await Bun.file(`${import.meta.dir}/fixtures/speech/or.priced.speech.json`).json();

interface Call { id: string; model: unknown; lang?: unknown; voice?: unknown }
let calls: Call[];
let asked: string[];
let rows: UsageRow[];
let clock: number;
let health: SpeechHealth;
/** Status per provider instead of a good answer. */
let status: Record<string, number>;

const idOf = (url: string) => (url.startsWith(LOCAL_BASE) ? "local" : (Object.entries(OTHERS).find(([, b]) => url.startsWith(b))?.[0] ?? url));
const net = (async (url: string, init: RequestInit = {}) => {
  const id = idOf(url);
  asked.push(url);
  if (init.method !== "POST") return Response.json(url.includes("/audio/speech/models") ? OR_SPEECH : url.endsWith("output_modalities=speech") ? OR_PRICED : { data: [] });
  if (init.body instanceof FormData) calls.push({ id, model: init.body.get("model"), lang: init.body.get("language") ?? undefined });
  else {
    const b = JSON.parse(String(init.body)) as { model: unknown; voice: unknown };
    calls.push({ id, model: b.model, voice: b.voice });
  }
  if (status[id]) return new Response("no", { status: status[id] });
  return init.body instanceof FormData ? Response.json({ text: "halo dunia", duration: 4 }) : new Response(WAV);
}) as unknown as typeof fetch;

const cfg = (speech: unknown = {}, more: object = {}) => ({ speech, ...more }) as unknown as Config;
const reader = (saved: Record<string, string>) => async (name: string) => saved[name] ?? null;
const noStats = () => undefined;
const used = () => calls.map((c) => c.id);

/** Listens as Telegram does: the order, the keys and the models of `c`. */
async function hear(c: Config, saved: Record<string, string> = {}, lang = "") {
  const order = speechSettings(c, noStats).listen;
  const keys = new Map(await Promise.all(order.map(async (id) => [id, await providerKey(id, c, reader(saved))] as const)));
  return transcribe(new Uint8Array([1, 2, 3]), "audio/ogg", { seconds: 4 }, {
    order, key: (id) => keys.get(id) ?? null, lang, health, files, base: OTHERS, fetch: net, now: () => clock, usage: (r) => void rows.push(r),
    model: (id, key) => listenModelOf(c, id, lang, key, { base: OTHERS, fetch: net }),
  });
}

/** Speaks as the host does; `token` is Custom's key. */
async function say(c: Config, saved: Record<string, string> = {}, text = "Halo dunia.", token = "") {
  const v = voiceSettings(c);
  const chain = speakChain({
    order: () => speechSettings(c, noStats).speak, key: (id) => providerKey(id, c, reader(saved)), base: OTHERS, health, files, now: () => clock, usage: (r) => void rows.push(r),
    pick: (id, lang, key) => speakPickOf(c, id, lang, key, undefined, { base: OTHERS, fetch: net }),
  });
  return chain.speak({ baseUrl: token ? OTHERS.server : "", model: v.model || "m", voice: v.voice, lang: "id", token }, text, { fetch: net });
}

beforeEach(() => {
  process.env.CM_LOCAL_SPEECH = "on";
  calls = [];
  asked = [];
  rows = [];
  status = {};
  clock = Date.parse("2026-12-29T10:00:00Z");
  health = new SpeechHealth(() => clock);
});
afterEach(() => {
  process.env.CM_LOCAL_SPEECH = "off";
});

describe("listening on this computer", () => {
  test("no key saved, Indonesian owner: it writes the note down for free and asks for no key", async () => {
    const r = await hear(cfg({}, { ownerLanguage: "Indonesian" }), {}, "id");
    expect(r).toMatchObject({ text: "halo dunia", via: "local", notice: null });
    expect(calls).toEqual([{ id: "local", model: "tinyasr-id-ms", lang: "id" }]);
    expect(rows).toMatchObject([{ id: "local", role: "listen", ok: true, usd: 0 }]);
  });

  test("with a key and nothing chosen OpenRouter goes first and this computer takes over", async () => {
    await hear(cfg(), OR_KEY);
    expect(used()).toEqual(["openrouter"]);
    calls = [];
    status = { openrouter: 500 };
    expect(await hear(cfg(), OR_KEY)).toMatchObject({ via: "local" });
    expect(used()).toEqual(["openrouter", "local"]);
  });

  test("OpenRouter as first choice stays first; this computer takes over when it fails", async () => {
    const c = cfg({ primary: { listen: "openrouter" } });
    expect(await hear(c, OR_KEY)).toMatchObject({ via: "openrouter" });
    expect(used()).toEqual(["openrouter"]);
    calls = [];
    status = { openrouter: 500 };
    expect(await hear(c, OR_KEY)).toMatchObject({ via: "local" });
    expect(used()).toEqual(["openrouter", "local"]);
  });

  test("an own order without it never calls it, not even when all others fail", async () => {
    status = { openrouter: 500 };
    expect(await hear(cfg({ auto: false, listen: ["openrouter", "openai"] }), OR_KEY)).toHaveProperty("why");
    expect(used()).toEqual(["openrouter"]);
  });

  test("two failures in a row put it aside for five minutes", async () => {
    // Its own order puts it first with a key saved.
    const c = cfg({ auto: false, listen: ["local", "openrouter"], primary: { listen: "openai" } });
    status = { local: 503 };
    await hear(c, OR_KEY);
    await hear(c, OR_KEY);
    calls = [];
    await hear(c, OR_KEY);
    expect(used()).toEqual(["openrouter"]);
    clock += 299_000;
    calls = [];
    await hear(c, OR_KEY);
    expect(used()).toEqual(["openrouter"]);
    clock += 2_000;
    calls = [];
    status = {};
    expect(await hear(c, OR_KEY)).toMatchObject({ via: "local" });
  });

  test.each([["Spanish", "es", "tinyasr-en-es-it-pt"], ["Malay", "ms", "tinyasr-id-ms"], [undefined, "id", "tinyasr-id-ms"]])("no language given, owner speaks %p: it is told %p", async (ownerLanguage, lang, model) => {
    await hear(cfg({}, { ownerLanguage }));
    expect(calls).toEqual([{ id: "local", model, lang }]);
  });

  test("French is heard by OpenRouter, without a notice", async () => {
    expect(await hear(cfg({}, { ownerLanguage: "French" }), OR_KEY)).toMatchObject({ via: "openrouter", notice: null });
    expect(used()).toEqual(["openrouter"]);
  });

  test("French without a key: one plain line and no request", async () => {
    expect(await hear(cfg({}, { ownerLanguage: "French" }))).toEqual({ why: SAY.lang, notice: null });
    expect(SAY.lang).toBe("This computer can't listen in that language; add an OpenAI or OpenRouter key in Settings › Voice, step 1.");
    expect([asked, rows]).toEqual([[], []]);
  });
});

describe("the time a voice note may take", () => {
  test("where this computer takes part it is never shorter than its own limit", () => {
    expect(listenTotalMs(4, cfg())).toBe(147_000); // 135 s + 2 s + 10 s
    expect(listenTotalMs(600, cfg())).toBe(445_000);
  });

  test("elsewhere it stays as it was", () => {
    expect(listenTotalMs(600, cfg({ auto: false, listen: ["openrouter"] }))).toBe(LISTEN_TOTAL_MS);
    expect(listenTotalMs(600, cfg({}, { ownerLanguage: "French" }))).toBe(LISTEN_TOTAL_MS);
    process.env.CM_LOCAL_SPEECH = "off";
    expect(listenTotalMs(600, cfg())).toBe(90_000);
  });
});

describe("speaking on this computer", () => {
  test.each([["F3", "F3"], ["alloy", "F1"]])("the saved voice %p is spoken by %p", async (voice, spoken) => {
    await say(cfg({}, { voice: { voice } }));
    expect(calls).toEqual([{ id: "local", model: "supertonic-3", voice: spoken }]);
    expect(rows).toMatchObject([{ id: "local", role: "speak", ok: true, usd: 0 }]);
    expect(rows[0]).not.toHaveProperty("countedUsd");
  });

  test("4,900 characters are one WAV; 5,100 go to the next provider", async () => {
    expect([...(await say(cfg(), {}, "a".repeat(4_900)))]).toEqual([...WAV]);
    expect(used()).toEqual(["local"]);
    calls = [];
    await say(cfg({ auto: false, speak: ["local", "openrouter"] }), OR_KEY, "a".repeat(5_100));
    expect(used()).toEqual(["openrouter"]);
    calls = [];
    await expect(say(cfg(), {}, "a".repeat(5_100))).rejects.toThrow("this computer speaks at most 5000 characters");
    expect(calls).toEqual([]);
  });

  test("own server with the automatic order: this computer only when chosen, Custom when it is the first choice", async () => {
    await say(cfg({ primary: { speak: "local" } }), {}, "Halo.", "own-key");
    await say(cfg({ primary: { speak: "server" } }), {}, "Halo.", "own-key");
    expect(used()).toEqual(["local", "server"]);
  });
});

describe("where this computer can't", () => {
  test("turned off, or on musl, everything is as before", async () => {
    expect(localHere(() => localSupported("linux", "x64", true))).toBe(false);
    process.env.CM_LOCAL_SPEECH = "off";
    expect(localHere()).toBe(false);
    expect(providerIds()).toEqual(["openai", "openrouter", "server"]);
    expect(speechSettings(cfg(), noStats)).toEqual({ listen: ["openrouter", "openai"], speak: ["server", "openrouter", "openai"], auto: true });
    expect(speechView(cfg(), () => null, [], clock).providers.map((p) => p.id)).toEqual(["openai", "openrouter", "server"]);
    expect(await hear(cfg())).toMatchObject({ why: "To use voice, add an OpenAI or OpenRouter key in Settings › Voice, step 1." });
    expect(asked).toEqual([]);
  });
});

describe("the Voice page's routes", () => {
  let db: Database;
  const mod = () => makeSpeechModule({
    builtIn: null, vault: { read: async () => null, put: async () => undefined, remove: async () => false }, config: async () => cfg(), write: async () => undefined,
    rows: async () => [], usage: async (r) => void rows.push(r), health, files, base: OTHERS, fetch: net,
  });
  const headers = { origin: `http://127.0.0.1:${PORT}`, "x-cm-token": SESSION, "content-type": "application/json" };
  const session = { readOnly: false, token: SESSION };
  async function write(method: string, path: string, body: unknown) {
    const res = await mod().write(new Request(`http://127.0.0.1:${PORT}${path}`, { method, headers, body: JSON.stringify(body) }), db, path, session, PORT);
    return { status: res.status, body: (await res.json()) as any };
  }
  beforeEach(() => void (db = openDb()));
  afterEach(() => db.close());

  test("opening the page and checking the keys ask nothing of the engine and show no address", async () => {
    const req = new Request(`http://127.0.0.1:${PORT}/api/speech`, { headers });
    const v = (await (await mod().read(db, new URL(req.url), req, session, PORT))!.json()) as any;
    expect(v).toMatchObject({ listenReady: true, speakReady: true });
    const here = v.providers.find((p: { id: SpeechProviderId }) => p.id === "local");
    expect(here).toMatchObject({ name: "This computer", listen: 2, speak: 3, status: "ready", free: true }); // behind the services, which have no key: it is the first that can be used
    expect(here).not.toHaveProperty("address");
    expect(JSON.stringify(v)).not.toContain(LOCAL_BASE);
    expect((await write("POST", "/api/speech/check", {})).body).toEqual({ results: [] });
    expect(asked).toEqual([]);
  });

  test("it takes no key and no address", async () => {
    expect(await write("PUT", "/api/speech/key/local", { token: "x".repeat(24) })).toMatchObject({ status: 400, body: { error: "This computer needs no key." } });
    expect(await write("PUT", "/api/speech/address/local", { baseUrl: OTHERS.openai })).toMatchObject({ status: 400, body: { error: "This computer has no address." } });
  });

  test("the light module and the engine mean the same address", () => expect(LOCAL_BASE).toBe(RUN_BASE));
});
