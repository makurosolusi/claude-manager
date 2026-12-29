import { afterAll, describe, expect, test } from "bun:test";
import { FALLBACK_VOICES } from "../src/voice/voice.config.ts";
import { NO_KEY } from "../src/speech/speech.catalog.ts";
import { LOCAL_BASE } from "../src/speech/local/local.here.ts";
import { audioType, listModels, listVoiceInfo, listVoices, pickModel, synthesize, TtsError, type TtsConfig, warmVoice, type WarmDeps } from "../src/voice/voice.tts.ts";

const TOKEN = "tok-secret-123";
const MP3 = new Uint8Array([0x49, 0x44, 0x33, 1, 2, 3]);
const seen: { auth: string | null; body: any; path: string }[] = [];
let mode: "ok" | "401" | "500" | "slow" | "empty" | "voices-list" | "voices-objs" | "voices-404" | "voices-info" = "ok";
const VOICE_INFO = { voices: [{ id: "F2" }, { id: "M1", gender: "female", description: " calm " }, { name: "Nova", gender: "Male" }, { id: "Q" }, 7] };

const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const path = new URL(req.url).pathname;
    seen.push({ auth: req.headers.get("authorization"), body: req.method === "POST" ? await req.json() : null, path });
    if (mode === "401") return new Response("no", { status: 401 });
    if (mode === "500") return new Response("boom", { status: 500 });
    if (mode === "slow") await Bun.sleep(500);
    if (mode === "empty") return new Response(new Uint8Array());
    if (path.endsWith("/models")) return mode === "voices-404" ? Response.json({ nope: true }) : Response.json({ data: [{ id: "whisper-1" }, { id: "supertonic-3" }, { id: "gpt-4o" }, { x: 1 }] });
    if (path.endsWith("/audio/voices")) {
      if (mode === "voices-404") return new Response("", { status: 404 });
      if (mode === "voices-info") return Response.json(VOICE_INFO);
      return Response.json(mode === "voices-objs" ? { voices: [{ id: "A" }, { name: "B" }, 7] } : ["X", "Y"]);
    }
    return new Response(MP3);
  },
});
afterAll(() => server.stop(true));
const cfg = (): TtsConfig => ({ baseUrl: `http://127.0.0.1:${server.port}/v1`, model: "m", voice: "F1", lang: "id", token: TOKEN });
const code = async (p: Promise<unknown>) => ((await p.then(() => null, (e) => e)) as TtsError).code;

describe("format, audio type and no key", () => {
  test("format is sent as response_format (mp3 by default); an empty or NO_KEY token sends no Authorization header", async () => {
    mode = "ok";
    seen.length = 0;
    await synthesize({ ...cfg(), format: "wav", token: NO_KEY }, "Hi.");
    await synthesize({ ...cfg(), token: "" }, "Hi.");
    expect(seen.map((s) => [s.body.response_format, s.auth])).toEqual([["wav", null], ["mp3", null]]);
  });
  test("audioType: RIFF is wav, anything else mp3", () => {
    expect(audioType(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0]))).toBe("audio/wav");
    expect(audioType(MP3)).toBe("audio/mpeg");
    expect(audioType(new Uint8Array())).toBe("audio/mpeg");
  });
});

describe("synthesize", () => {
  test("posts the OpenAI-style body with the bearer token and returns the audio", async () => {
    mode = "ok";
    seen.length = 0;
    const audio = await synthesize(cfg(), "Halo dunia.");
    expect([...audio]).toEqual([...MP3]);
    expect(seen[0]!.path).toBe("/v1/audio/speech");
    expect(seen[0]!.auth).toBe(`Bearer ${TOKEN}`);
    expect(seen[0]!.body).toEqual({ model: "m", voice: "F1", input: "Halo dunia.", response_format: "mp3", lang: "id" });
  });
  test("401 is auth, 500 is server, no answer in time is timeout, empty audio is format", async () => {
    mode = "401";
    expect(await code(synthesize(cfg(), "x"))).toBe("auth");
    mode = "500";
    expect(await code(synthesize(cfg(), "x"))).toBe("server");
    mode = "slow";
    expect(await code(synthesize(cfg(), "x", { timeoutMs: 50 }))).toBe("timeout");
    mode = "empty";
    expect(await code(synthesize(cfg(), "x"))).toBe("format");
  });
  test("429 is rate with its retry-after, 402 is billing, 400/413/422 are input", async () => {
    const answer = (status: number, headers: Record<string, string> = {}) => (async () => new Response("x", { status, headers })) as unknown as typeof fetch;
    const err = (await synthesize(cfg(), "x", { fetch: answer(429, { "retry-after": "90" }) }).catch((e) => e)) as TtsError;
    expect([err.code, err.retryAfterS]).toEqual(["rate", 90]);
    expect(((await synthesize(cfg(), "x", { fetch: answer(429) }).catch((e) => e)) as TtsError).retryAfterS).toBeNull();
    expect(await code(synthesize(cfg(), "x", { fetch: answer(402) }))).toBe("billing");
    for (const s of [400, 413, 422]) expect(await code(synthesize(cfg(), "x", { fetch: answer(s) }))).toBe("input");
  });
  test("a redirect is not followed and is a server error", async () => {
    let calls = 0;
    const f = (async (_u: string, init: RequestInit) => {
      calls++;
      expect(init.redirect).toBe("manual");
      return new Response(null, { status: 302, headers: { location: "https://evil.example/x" } });
    }) as unknown as typeof fetch;
    expect(await code(synthesize(cfg(), "x", { fetch: f }))).toBe("server");
    expect(calls).toBe(1);
  });
  test("a refused connection is network, and the token is not in the message", async () => {
    const bad = { ...cfg(), baseUrl: "http://127.0.0.1:1/v1" };
    const err = (await synthesize(bad, "x").then(() => null, (e) => e)) as TtsError;
    expect(err.code).toBe("network");
    expect(err.message).not.toContain(TOKEN);
  });
  test("refuses a non-loopback address under test, before anything is sent", async () => {
    await expect(synthesize({ ...cfg(), baseUrl: "https://example.com/v1" }, "x", { fetch: (() => Promise.reject(new Error("must not be called"))) as unknown as typeof fetch })).rejects.toThrow(/only localhost/);
  });
});

describe("listVoices", () => {
  test("reads a list of names or objects", async () => {
    mode = "voices-list";
    expect(await listVoices(cfg())).toEqual(["X", "Y"]);
    mode = "voices-objs";
    expect(await listVoices(cfg())).toEqual(["A", "B"]);
  });
  test("falls back to the built-in names on 404, a server error or no server", async () => {
    mode = "voices-404";
    expect(await listVoices(cfg())).toEqual([...FALLBACK_VOICES]);
    mode = "500";
    expect(await listVoices(cfg())).toEqual([...FALLBACK_VOICES]);
    expect(await listVoices({ ...cfg(), baseUrl: "http://127.0.0.1:1/v1" })).toEqual([...FALLBACK_VOICES]);
  });
  test("a refused token still throws", async () => {
    mode = "401";
    expect(await code(listVoices(cfg()))).toBe("auth");
  });
});

describe("listVoiceInfo", () => {
  test("keeps the server's gender and description; gender otherwise from the F/M prefix", async () => {
    mode = "voices-info";
    expect(await listVoiceInfo(cfg())).toEqual([
      { id: "F2", gender: "female" },
      { id: "M1", gender: "female", description: "calm" },
      { id: "Nova", gender: "male" },
      { id: "Q", gender: null },
    ]);
  });
  test("falls back to the built-in voices with their prefix gender; a refused token still throws", async () => {
    mode = "voices-404";
    const list = await listVoiceInfo(cfg());
    expect(list.map((v) => v.id)).toEqual([...FALLBACK_VOICES]);
    expect(list[0]!.gender).toBe("female");
    expect(list.at(-1)!.gender).toBe("male");
    mode = "401";
    expect(await code(listVoiceInfo(cfg()))).toBe("auth");
  });
});

describe("warmVoice", () => {
  const settle = () => Bun.sleep(1);
  const clock = { now: 1_000_000 };
  const asked: [string, unknown][] = [];
  const logged: string[] = [];
  let ready = true;
  let answer: () => Promise<Response> = async () => Response.json({ ok: true });
  const deps: WarmDeps = {
    ready: () => ready,
    fetch: async (url, init) => (asked.push([url, JSON.parse(init!.body as string)]), answer()),
    now: () => clock.now,
    log: (line) => logged.push(line),
  };

  test("asks the engine at most once in 20 s, only when this computer can speak, and a failure is one line", async () => {
    ready = false;
    warmVoice(deps);
    await settle();
    expect(asked).toEqual([]);
    ready = true;
    warmVoice(deps);
    warmVoice(deps);
    clock.now += 19_999;
    warmVoice(deps);
    await settle();
    expect(asked).toEqual([[`${LOCAL_BASE}/warm`, { speak: true }]]);
    answer = async () => new Response("", { status: 501 });
    clock.now += 1;
    expect(warmVoice(deps)).toBeUndefined();
    await settle();
    answer = () => Promise.reject(new Error("no engine"));
    clock.now += 20_000;
    warmVoice(deps);
    await settle();
    expect(logged).toEqual(["voice: the voice could not be loaded ahead: the engine answered HTTP 501", "voice: the voice could not be loaded ahead: no engine"]);
  });
});

describe("listModels and pickModel", () => {
  test("reads an OpenAI-style model list and picks the speech-looking one", async () => {
    mode = "ok";
    const ids = await listModels(cfg());
    expect(ids).toEqual(["whisper-1", "supertonic-3", "gpt-4o"]);
    expect(seen.at(-1)).toMatchObject({ path: "/v1/models", auth: `Bearer ${TOKEN}` });
    expect(pickModel(ids, "fallback")).toBe("supertonic-3");
    expect(pickModel(["tts-1-hd"], "fallback")).toBe("tts-1-hd");
    expect(pickModel(["gpt-4o", "whisper-1"], "fallback")).toBe("fallback");
  });
  test("any failure is an empty list, so the default model stays (never throws, even on a refused key)", async () => {
    for (const m of ["500", "401", "voices-404"] as const) {
      mode = m;
      expect(await listModels(cfg())).toEqual([]);
    }
    expect(await listModels({ ...cfg(), baseUrl: "http://127.0.0.1:1/v1" })).toEqual([]);
  });
});
