import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import type { Config } from "../src/config/config.store.ts";
import { accessPrint } from "../src/speech/speech.address.ts";
import { type ModelsDeps, resetModelCache } from "../src/speech/speech.models.fetch.ts";
import { probeProvider } from "../src/speech/speech.probe.ts";
import type { SpeechProviderId } from "../src/speech/speech.types.ts";

// The connection test of a provider against a fake local server. Nothing leaves this machine.

const fixture = (name: string): Promise<unknown> => Bun.file(`${import.meta.dir}/fixtures/speech/${name}.json`).json();
const FIX: Record<string, unknown> = {
  "/openai/models": await fixture("openai.models"),
  "/custom/models": await fixture("custom.models"),
  "/or/key": { data: { label: "test" } },
  "/or/audio/speech/models": await fixture("or.speech"),
  "/or/models?output_modalities=speech": await fixture("or.priced.speech"),
  "/or/audio/transcriptions/models": await fixture("or.stt"),
  "/or/models?output_modalities=transcription": await fixture("or.priced.stt"),
  "/or/models?output_modalities=audio": { data: [{ id: "openai/gpt-audio-1.5", architecture: { output_modalities: ["text", "audio"] } }] },
  "/chat/models": { hello: "not a list" },
};
const KEY = "k".repeat(24); // test-only
const BAD = "b".repeat(24); // test-only
let seen: { path: string; auth: string | null; method: string }[] = [];
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const u = new URL(req.url);
    const path = u.pathname + u.search;
    seen.push({ path, auth: req.headers.get("authorization"), method: req.method });
    if (path.startsWith("/moved/")) return new Response(null, { status: 302, headers: { location: `${u.origin}/elsewhere` } });
    if (path.startsWith("/broken/")) return new Response("oops", { status: 503 });
    if (path.startsWith("/page/")) return new Response("<html>hi</html>");
    const listsAnyone = path.startsWith("/or/") && path !== "/or/key"; // as OpenRouter does
    if (req.headers.get("authorization") === `Bearer ${BAD}` && !listsAnyone) return new Response("no", { status: 401 });
    return FIX[path] ? Response.json(FIX[path]) : new Response("?", { status: 404 });
  },
});
afterAll(() => server.stop(true));
const at = (p: string) => `http://127.0.0.1:${server.port}${p}`;

/** Deps whose addresses are the ones saved in the config, as in the app. */
const deps = (o: { openai?: string; openrouter?: string; custom?: string; key?: string | null; open?: boolean } = {}): ModelsDeps => ({
  config: { speech: { baseUrls: { openai: o.openai ?? at("/openai"), openrouter: o.openrouter ?? at("/or") }, customOpen: o.open }, voice: { baseUrl: o.custom ?? at("/custom") } } as unknown as Config,
  key: () => (o.key === undefined ? KEY : o.key),
});
const none = { listen: 0, speak: 0, live: 0, realtime: 0, other: 0, unknown: 0 };
const reason = async (d: ModelsDeps, id: SpeechProviderId = "openai") => {
  const r = await probeProvider(id, d);
  expect(r).toMatchObject({ ok: false, counts: none, ms: expect.any(Number) });
  return r.reason;
};

beforeEach(() => {
  resetModelCache();
  seen = [];
});

describe("a connection that works", () => {
  test("OpenAI: counts per use; a model with two uses counts in both, an unknown one as unknown", async () => {
    const r = await probeProvider("openai", deps());
    expect(r).toEqual({ ok: true, counts: { listen: 3, speak: 3, live: 3, realtime: 3, other: 2, unknown: 1 }, ms: expect.any(Number) });
    expect(seen).toEqual([{ path: "/openai/models", auth: `Bearer ${KEY}`, method: "GET" }]);
  });

  test("OpenRouter: the key is checked on its own, the uses come from its metadata, and nothing is realtime", async () => {
    const r = await probeProvider("openrouter", deps());
    expect(r).toMatchObject({ ok: true, counts: { live: 0, realtime: 0, other: 1, unknown: 0 } });
    expect(r.counts.listen).toBeGreaterThan(0);
    expect(r.counts.speak).toBeGreaterThan(0);
    expect(seen.map((s) => s.path)).toContain("/or/key");
    expect(seen.every((s) => s.method === "GET")).toBe(true); // no paid call
  });

  test("Custom: a name that says nothing is unknown; with no key needed no Authorization header is sent", async () => {
    expect(await probeProvider("server", deps({ key: null, open: true }))).toMatchObject({ ok: true, counts: { ...none, listen: 1, speak: 1, unknown: 1 } });
    expect(seen.map((s) => s.auth)).toEqual([null, null]);
  });
});

describe("a connection that doesn't", () => {
  test("each cause in plain words", async () => {
    expect(await reason(deps({ key: null }))).toBe("No OpenAI key yet. Paste one first.");
    expect(seen).toEqual([]);
    expect(await reason(deps({ key: BAD }))).toBe("OpenAI refused the key. Paste a new one.");
    expect(await reason(deps({ openai: "http://127.0.0.1:1" }))).toBe("Nothing answers at this address. Check it for typing mistakes.");
    for (const path of ["/nowhere", "/chat", "/page"]) expect(await reason(deps({ openai: at(path) }))).toContain("not like an OpenAI-style server");
    expect(await reason(deps({ openai: at("/broken") }))).toBe("OpenAI answered with an error (503). Try again later.");
    const slow = (async () => { throw new DOMException("slow", "TimeoutError"); }) as unknown as typeof fetch;
    expect(await reason({ ...deps(), fetch: slow })).toBe("OpenAI did not answer within 8 seconds.");
  });

  test("OpenRouter lists its models to anyone, so a bad key is still found out", async () => {
    expect(await reason(deps({ key: BAD }), "openrouter")).toBe("OpenRouter refused the key. Paste a new one.");
  });

  test("a redirect is not followed, so the key does not travel on", async () => {
    expect(await reason(deps({ openai: at("/moved") }))).toBe("This address sends visitors on to another one. Use the final address.");
    expect(seen.map((s) => s.path)).toEqual(["/moved/models"]);
  });

  test("a saved address that can't be used gets no request, and the key doesn't go to the default instead", async () => {
    const urls: string[] = [];
    const spy = (async (url: string) => { urls.push(String(url)); return Response.json({ data: [] }); }) as unknown as typeof fetch;
    expect(await reason({ ...deps({ openai: "http://example.com/v1" }), fetch: spy })).toContain("can't be used");
    expect(urls).toEqual([]);
  });

  test("no reason or callback holds the key", async () => {
    const prints: string[] = [];
    const r = await probeProvider("openai", deps({ key: BAD }), (p) => prints.push(p));
    expect(prints).toEqual([accessPrint("openai", BAD, at("/openai"))]);
    expect(JSON.stringify([r, prints])).not.toContain(BAD);
  });
});
