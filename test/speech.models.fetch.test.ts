import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import type { Config } from "../src/config/config.store.ts";
import { MODELS_CACHE_MAX, MODELS_FRESH_MS, MODELS_STALE_MS, type ModelsDeps, providerModels, resetModelCache } from "../src/speech/speech.models.fetch.ts";
import type { SpeechProviderId } from "../src/speech/speech.types.ts";

const fixture = (name: string): Promise<unknown> => Bun.file(`${import.meta.dir}/fixtures/speech/${name}.json`).json();
const FIX: Record<string, unknown> = {
  "/or/audio/speech/models": await fixture("or.speech"),
  "/or/models?output_modalities=speech": await fixture("or.priced.speech"),
  "/openai/models": await fixture("openai.models"),
  "/custom/models": await fixture("custom.models"),
};
const KEY = "gsk-secret-models-1";
let mode: "ok" | "down" | "redirect" | "huge" = "ok";
const seen: { path: string; auth: string | null }[] = [];
const server = Bun.serve({
  port: 0,
  fetch(req) {
    const u = new URL(req.url);
    const path = u.pathname + u.search;
    seen.push({ path, auth: req.headers.get("authorization") });
    if (mode === "down") return new Response("no", { status: 503 });
    if (mode === "redirect") return new Response(null, { status: 302, headers: { location: `${u.origin}/elsewhere` } });
    if (mode === "huge") return new Response(`{"data":"${"x".repeat(4_100_000)}"}`);
    return FIX[path] ? Response.json(FIX[path]) : new Response("?", { status: 404 });
  },
});
afterAll(() => server.stop(true));
const at = (p: string) => `http://127.0.0.1:${server.port}${p}`;

let t: number;
let logs: string[];
const deps = (key: string | null = KEY, speech: unknown = undefined): ModelsDeps => ({
  config: { speech, voice: { baseUrl: at("/custom") } } as unknown as Config,
  key: () => key,
  base: { openrouter: at("/or"), openai: at("/openai"), server: at("/custom") },
  now: () => t,
  log: (l) => void logs.push(l),
});

beforeEach(() => {
  resetModelCache();
  mode = "ok";
  seen.length = 0;
  logs = [];
  t = Date.UTC(2026, 11, 21, 6);
});

describe("providerModels", () => {
  test("OpenRouter joins both lists; without a key it still lists, as needs-key, with no Authorization header", async () => {
    const r = await providerModels("openrouter", "speak", deps(null));
    expect(r.list).toMatchObject({ id: "openrouter", state: "needs-key" });
    expect(r.models.find((m) => m.id === "microsoft/mai-voice-2.1-flash")!.price).toEqual({ usd: 15, unit: "mchar" });
    expect(seen.every((s) => s.auth === null)).toBe(true);
  });

  test("kept 24 h: a second read does not ask again, a day later it does", async () => {
    await providerModels("openai", "listen", deps());
    await providerModels("openai", "listen", deps());
    expect(seen).toHaveLength(1);
    expect(seen[0]!.auth).toBe(`Bearer ${KEY}`);
    t += MODELS_FRESH_MS + 1;
    expect((await providerModels("openai", "listen", deps())).list.state).toBe("ok");
    expect(seen).toHaveLength(2);
  });

  test("refresh refetches at most once a minute", async () => {
    await providerModels("openai", "listen", deps());
    await providerModels("openai", "listen", deps(), { refresh: true });
    expect(seen).toHaveLength(1);
    t += 61_000;
    await providerModels("openai", "listen", deps(), { refresh: true });
    expect(seen).toHaveLength(2);
  });

  test("a failure serves the last good list as stale for up to 7 days, then failed; the key is in no answer or log", async () => {
    await providerModels("openai", "listen", deps());
    mode = "down";
    t += MODELS_FRESH_MS + 1;
    const stale = await providerModels("openai", "listen", deps());
    expect(stale.list).toMatchObject({ state: "stale", why: "answered 503" });
    expect(stale.models.map((m) => m.id)).toContain("gpt-transcribe");
    t += MODELS_STALE_MS;
    const failed = await providerModels("openai", "listen", deps());
    expect(failed).toMatchObject({ models: [], list: { state: "failed" } });
    expect(JSON.stringify([stale, failed, logs])).not.toContain(KEY);
  });

  test("a redirect fails; a list over 4 MB fails", async () => {
    mode = "redirect";
    expect((await providerModels("openai", "listen", deps())).list).toMatchObject({ state: "failed", why: "redirected (302)" });
    mode = "huge";
    expect((await providerModels("openai", "speak", deps())).list.state).toBe("failed");
  });

  test("at most 12 lists are kept: the oldest is dropped", async () => {
    for (let i = 0; i <= MODELS_CACHE_MAX; i++) await providerModels("openai", "listen", deps(`key-${i}`));
    seen.length = 0;
    await providerModels("openai", "listen", deps(`key-${MODELS_CACHE_MAX}`));
    expect(seen).toHaveLength(0);
    await providerModels("openai", "listen", deps("key-0"));
    expect(seen).toHaveLength(1);
  });

  test("no key: OpenAI lists nothing and is not asked; Custom needs a key unless customOpen, then sends no header", async () => {
    expect((await providerModels("openai", "speak", deps(null))).list.state).toBe("needs-key");
    expect(seen).toHaveLength(0);
    expect((await providerModels("server", "listen", deps(null))).list.state).toBe("needs-key");
    const open = await providerModels("server" as SpeechProviderId, "listen", deps(null, { customOpen: true }));
    expect(open).toMatchObject({ list: { state: "ok" }, models: [{ id: "whisper-small" }] });
    expect(seen.map((s) => s.auth)).toEqual([null]);
  });
});
