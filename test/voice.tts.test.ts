import { afterAll, describe, expect, test } from "bun:test";
import { FALLBACK_VOICES } from "../src/voice/voice.config.ts";
import { listVoices, synthesize, TtsError, type TtsConfig } from "../src/voice/voice.tts.ts";

const TOKEN = "tok-secret-123";
const MP3 = new Uint8Array([0x49, 0x44, 0x33, 1, 2, 3]);
const seen: { auth: string | null; body: any; path: string }[] = [];
let mode: "ok" | "401" | "500" | "slow" | "empty" | "voices-list" | "voices-objs" | "voices-404" = "ok";

const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const path = new URL(req.url).pathname;
    seen.push({ auth: req.headers.get("authorization"), body: req.method === "POST" ? await req.json() : null, path });
    if (mode === "401") return new Response("no", { status: 401 });
    if (mode === "500") return new Response("boom", { status: 500 });
    if (mode === "slow") await Bun.sleep(500);
    if (mode === "empty") return new Response(new Uint8Array());
    if (path.endsWith("/audio/voices")) {
      if (mode === "voices-404") return new Response("", { status: 404 });
      return Response.json(mode === "voices-objs" ? { voices: [{ id: "A" }, { name: "B" }, 7] } : ["X", "Y"]);
    }
    return new Response(MP3);
  },
});
afterAll(() => server.stop(true));
const cfg = (): TtsConfig => ({ baseUrl: `http://127.0.0.1:${server.port}/v1`, model: "m", voice: "F1", lang: "id", token: TOKEN });
const code = async (p: Promise<unknown>) => ((await p.then(() => null, (e) => e)) as TtsError).code;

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
