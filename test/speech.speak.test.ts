import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import type { Config } from "../src/config/config.store.ts";
import { anySpeakKey, pickVoice, speakChain, type SpeakDeps } from "../src/speech/speech.speak.ts";
import type { SpeechProviderId, UsageRow } from "../src/speech/speech.types.ts";
import { TtsError, type TtsConfig } from "../src/voice/voice.tts.ts";

const MP3 = new Uint8Array([0x49, 0x44, 0x33, 9]);
const MODELS = { data: [{ id: "other/tts", voices: [{ id: "id-ID-Other" }] }, { id: "microsoft/mai-voice-2.1-flash", voices: [{ id: "en-US-Ava", language: "en-US" }, { id: "Gadis", language: "id-ID" }] }] };
const seen: { path: string; auth: string | null; body: any }[] = [];
let primary = 200;
let primaryHeaders: Record<string, string> = {};
let models: unknown = MODELS;

const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const path = new URL(req.url).pathname;
    seen.push({ path, auth: req.headers.get("authorization"), body: req.method === "POST" ? await req.json() : null });
    if (path === "/primary/audio/speech") return primary === 200 ? new Response(MP3) : new Response("no", { status: primary, headers: primaryHeaders });
    if (path === "/or/audio/speech/models") return models === "redirect" ? new Response(null, { status: 302, headers: { location: `${new URL(req.url).origin}/evil` } }) : Response.json(models);
    if (path === "/or/audio/speech") return new Response(MP3);
    return new Response("?", { status: 404 });
  },
});
afterAll(() => server.stop(true));
const url = (p: string) => `http://127.0.0.1:${server.port}${p}`;
const cfg = (token = "srv-key"): TtsConfig => ({ baseUrl: url("/primary"), model: "m", voice: "F1", lang: "id", token });

function rig(over: Partial<SpeakDeps> = {}) {
  const clock = { t: Date.parse("2026-12-21T10:00:00Z") };
  const rows: UsageRow[] = [];
  const logs: string[] = [];
  const keys: Partial<Record<SpeechProviderId, string>> = { openrouter: "or-key" };
  const chain = speakChain({ order: () => ["server", "openrouter"], key: async (id) => keys[id] ?? null, base: { openrouter: url("/or") }, now: () => clock.t, log: (l) => void logs.push(l), usage: (r) => void rows.push(r), ...over });
  return { chain, clock, rows, logs, keys };
}
const paths = () => seen.map((s) => s.path);

beforeEach(() => {
  seen.length = 0;
  primary = 200;
  primaryHeaders = {};
  models = MODELS;
});

describe("speakChain", () => {
  test("the speech server answers: no fallback, no note, a usage row with the character count", async () => {
    const r = rig();
    expect([...(await r.chain.speak(cfg(), "Halo dunia."))]).toEqual([...MP3]);
    expect(paths()).toEqual(["/primary/audio/speech"]);
    expect(r.chain.notice()).toBeNull();
    expect(r.rows).toEqual([{ at: "2026-12-21T10:00:00.000Z", role: "speak", id: "server", ok: true, chars: 11, usd: null, ms: 0, model: "m", print: expect.stringMatching(/^[0-9a-f]{16}$/) }]); // the test clock stands still
  });

  test("Custom without an address is left out of the chain: the next one speaks and nothing is held against Custom", async () => {
    const r = rig({ order: () => ["server", "openrouter"] });
    await r.chain.speak({ ...cfg(), baseUrl: "" }, "x");
    expect(paths()).toEqual(["/or/audio/speech/models", "/or/audio/speech"]);
    expect(r.rows.map((x) => [x.id, x.ok])).toEqual([["openrouter", true]]);
    expect(r.chain.notice()).toBeNull();
    expect(await r.chain.access({ ...cfg(), baseUrl: "" })).not.toContain("server");
  });

  test("a 5xx falls back to OpenRouter's Indonesian voice, with its own key, and says so once in plain words", async () => {
    primary = 500;
    const r = rig();
    await r.chain.speak(cfg(), "Satu kabar.");
    expect(paths()).toEqual(["/primary/audio/speech", "/or/audio/speech/models", "/or/audio/speech"]);
    const post = seen.at(-1)!;
    expect(post.auth).toBe("Bearer or-key");
    expect(post.body).toMatchObject({ model: "microsoft/mai-voice-2.1-flash", voice: "Gadis", input: "Satu kabar.", lang: "id" });
    expect(r.chain.notice()).toBe("Custom is not answering; OpenRouter speaks meanwhile.");
    expect(r.rows.map((x) => [x.id, x.ok, x.cls, x.chars, x.fallback])).toEqual([["server", false, "server", undefined, undefined], ["openrouter", true, undefined, 11, true]]);
    expect(JSON.stringify(r.rows)).not.toContain("Satu");
    seen.length = 0;
    await r.chain.speak(cfg(), "Dua.");
    expect(paths()).toEqual(["/primary/audio/speech", "/or/audio/speech"]); // the voice pick is kept for a day
  });

  test("a 429 cools the server down for its retry-after, so the next update goes straight to OpenRouter", async () => {
    primary = 429;
    primaryHeaders = { "retry-after": "600" };
    const r = rig();
    await r.chain.speak(cfg(), "x");
    expect(r.rows[0]).toMatchObject({ id: "server", ok: false, cls: "rate", until: "2026-12-21T10:10:00.000Z" });
    expect(r.chain.notice()).toMatch(/^Custom is at its limit until \d\d:\d\d; OpenRouter speaks meanwhile\.$/);
    seen.length = 0;
    r.clock.t += 60_000;
    await r.chain.speak(cfg(), "y");
    expect(paths()).toEqual(["/or/audio/speech"]);
    primary = 200;
    r.clock.t += 10 * 60_000;
    await r.chain.speak(cfg(), "z");
    expect(paths().at(-1)).toBe("/primary/audio/speech");
    expect(r.chain.notice()).toBeNull();
  });

  test("a redirecting voice list is refused, not followed, and OpenRouter does not speak", async () => {
    primary = 503;
    models = "redirect";
    const r = rig();
    await expect(r.chain.speak(cfg(), "x")).rejects.toBeInstanceOf(TtsError);
    expect(paths()).not.toContain("/evil");
    expect(paths()).not.toContain("/or/audio/speech");
    expect(r.logs.join("\n")).toContain("redirected (302)");
  });

  test("a voice list over 1 MB is not used", async () => {
    primary = 503;
    models = { data: [{ id: "big/tts", pad: "x".repeat(1_100_000), voices: [{ id: "Gadis", language: "id-ID" }] }] };
    const r = rig();
    await expect(r.chain.speak(cfg(), "x")).rejects.toBeInstanceOf(TtsError);
    expect(paths()).not.toContain("/or/audio/speech");
  });

  test("no Indonesian voice: OpenRouter is skipped with a plain note and the server's error is thrown; 'none' is cached too", async () => {
    primary = 503;
    models = { data: [{ id: "x/tts", voices: [{ id: "Ava", language: "en-US" }] }] };
    const r = rig();
    const err = await r.chain.speak(cfg(), "x").then(() => null, (e) => e);
    expect(err).toBeInstanceOf(TtsError);
    expect((err as TtsError).code).toBe("server");
    expect(r.chain.notice()).toBe("OpenRouter has no Indonesian voice, so it can't speak instead.");
    expect(paths()).not.toContain("/or/audio/speech");
    seen.length = 0;
    await r.chain.speak(cfg(), "x").catch(() => null);
    expect(paths()).not.toContain("/or/audio/speech/models");
  });

  test("without a server token only OpenRouter is asked; without any key nothing is and a refusal is thrown", async () => {
    const r = rig();
    expect(await r.chain.hasFallback()).toBe(true);
    await r.chain.speak(cfg(""), "x");
    expect(paths()).toEqual(["/or/audio/speech/models", "/or/audio/speech"]);
    expect(r.chain.notice()).toBe("Custom has no key; OpenRouter speaks meanwhile.");
    delete r.keys.openrouter;
    expect(await r.chain.hasFallback()).toBe(false);
    seen.length = 0;
    expect(((await r.chain.speak(cfg(""), "x").catch((e) => e)) as TtsError).code).toBe("auth");
    expect(seen).toHaveLength(0);
  });

  test("a refused server token alone is not marked refused (the host's pause retries it); with a fallback it is skipped", async () => {
    primary = 401;
    const alone = rig();
    delete alone.keys.openrouter;
    await alone.chain.speak(cfg(), "x").catch(() => null);
    await alone.chain.speak(cfg(), "x").catch(() => null);
    expect(paths()).toEqual(["/primary/audio/speech", "/primary/audio/speech"]);
    seen.length = 0;
    const r = rig();
    await r.chain.speak(cfg(), "x");
    await r.chain.speak(cfg(), "x");
    expect(paths()).toEqual(["/primary/audio/speech", "/or/audio/speech/models", "/or/audio/speech", "/or/audio/speech"]);
    expect(r.chain.notice()).toBe("Custom refused its key; OpenRouter speaks meanwhile.");
  });

  test("a refusal belongs to the address too: the same key is tried at once at a corrected address, and not again at the refused one", async () => {
    primary = 401;
    const r = rig();
    await r.chain.speak(cfg(), "x");
    seen.length = 0;
    await r.chain.speak(cfg(), "x"); // same key, same address: skipped
    expect(paths()).toEqual(["/or/audio/speech"]);
    seen.length = 0;
    await r.chain.speak({ ...cfg(), baseUrl: url("/or") }, "x");
    expect(seen.map((s) => [s.path, s.auth])).toEqual([["/or/audio/speech", "Bearer srv-key"]]);
    expect(r.chain.notice()).toBeNull();
  });

  test("pick(): its model, voice and wav format are sent; the cost is characters × price; the row carries the model", async () => {
    primary = 500;
    const r = rig({ pick: async () => ({ model: "or/tts", voice: "Ardi", format: "wav", price: { usd: 15, unit: "mchar" } }) });
    await r.chain.speak(cfg(), "Satu kabar.");
    expect(paths()).toEqual(["/primary/audio/speech", "/or/audio/speech"]);
    expect(seen.at(-1)!.body).toMatchObject({ model: "or/tts", voice: "Ardi", response_format: "wav" });
    const ok = r.rows.at(-1)!;
    expect(ok).toMatchObject({ id: "openrouter", ok: true, chars: 11, model: "or/tts" });
    expect(ok.usd).toBeCloseTo((11 / 1_000_000) * 15);
  });

  test("a text longer than the model's limit skips that provider with a log line; a null pick skips it too", async () => {
    primary = 500;
    const long = "x".repeat(201);
    const r = rig({ pick: async () => ({ model: "canopylabs/orpheus-v1-english", voice: "troy", maxChars: 200 }) });
    await expect(r.chain.speak(cfg(), long)).rejects.toBeInstanceOf(TtsError);
    expect(paths()).toEqual(["/primary/audio/speech"]);
    expect(r.logs.some((l) => l.includes("speaks at most 200 characters, this is 201; skipped"))).toBe(true);
    seen.length = 0;
    const none = rig({ pick: async () => null });
    await expect(none.chain.speak(cfg(), "x")).rejects.toBeInstanceOf(TtsError);
    expect(paths()).toEqual(["/primary/audio/speech"]);
  });
});

describe("pickVoice", () => {
  test("prefers the catalog model, then reads voice tags, id prefixes and model-level languages", () => {
    expect(pickVoice(MODELS, "id", "microsoft/mai-voice-2.1-flash")).toEqual({ model: "microsoft/mai-voice-2.1-flash", voice: "Gadis" });
    expect(pickVoice(MODELS, "id", undefined)).toEqual({ model: "other/tts", voice: "id-ID-Other" });
    expect(pickVoice([{ id: "m", languages: ["English", "Indonesian"], voices: ["Nova"] }], "id", undefined)).toEqual({ model: "m", voice: "Nova" });
    expect(pickVoice({ data: [{ id: "m", voices: [{ id: "Ava", locale: "en-US" }] }] }, "id", undefined)).toBeNull();
    expect(pickVoice(null, "id", undefined)).toBeNull();
    for (const odd of [42, "x", [null, 1, "a"], { data: "no" }, { data: [{ id: "m", voices: [null, 7, { id: 5 }, [], { language: 3 }] }] }, { data: [{ id: "m", voices: "Ava" }] }, [{ id: 9 }]]) {
      expect(pickVoice(odd, "id", "m")).toBeNull();
    }
  });
});

describe("anySpeakKey", () => {
  test("the first saved key in the speaking order, by its vault name", async () => {
    const vault: Record<string, string> = { "speech-key-openrouter": "or" };
    const saved = { voice: { baseUrl: "http://127.0.0.1:9/v1" } } as unknown as Config;
    expect(await anySpeakKey(["server", "openrouter"], async (n) => vault[n] ?? null, saved)).toBe("or");
    vault["tts-token"] = "srv";
    expect(await anySpeakKey(["server", "openrouter"], async (n) => vault[n] ?? null, saved)).toBe("srv");
    expect(await anySpeakKey([], async () => "x", saved)).toBeNull();
  });

  test("without an address Custom's key makes nothing ready; an unusable one is not the same as none", async () => {
    const onlyCustom = async (n: string) => (n === "tts-token" ? "srv" : null);
    expect(await anySpeakKey(["server", "openrouter"], onlyCustom, {} as Config)).toBeNull();
    expect(await anySpeakKey(["server"], onlyCustom, { voice: { baseUrl: "http://example.com/v1" } } as unknown as Config)).toBe("srv");
  });
});
