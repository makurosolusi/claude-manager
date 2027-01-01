import type { Config } from "../../../src/config/config.store.ts";
import { LOCAL_BASE } from "../../../src/speech/local/local.here.ts";
import type { LocalFiles } from "../../../src/speech/local/local.ready.ts";

// A stand-in for the engine of this computer: no model is loaded and nothing is downloaded. Every other address throws and is written down.

export const WAV = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2]);

/** This computer's files, all here or all missing; `asked` = the fetches started, as "listen id". */
export const fakeFiles = (here = true): LocalFiles & { asked: string[]; there: boolean } => {
  const f = {
    asked: [] as string[], there: here,
    here: () => f.there,
    fetch: (role: string, lang: string) => void f.asked.push(`${role} ${lang}`),
    state: () => (f.there ? { state: "ready" as const, done: 1, total: 1 } : { state: "fetching" as const, done: 0, total: 1 }),
  };
  return f;
};

export interface EngineCall { path: string; model: unknown; lang?: unknown; prompt?: unknown; voice?: unknown; input?: unknown }
export function fakeEngine() {
  const e = {
    /** Every address asked that is not this computer's engine; each one threw. */
    outside: [] as string[],
    calls: [] as EngineCall[],
    status: 200,
    text: "halo dunia",
    fetch: (async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!url.startsWith(`${LOCAL_BASE}/`)) {
        e.outside.push(url);
        throw new Error(`a request left this computer: ${new URL(url).host}`);
      }
      const path = url.slice(LOCAL_BASE.length);
      const form = init.body instanceof FormData ? init.body : null;
      const json = form ? null : (JSON.parse(String(init.body)) as Record<string, unknown>);
      const prompt = form?.get("prompt");
      e.calls.push({ path, model: form ? form.get("model") : json!.model, ...(form ? { lang: form.get("language"), ...(prompt ? { prompt } : {}) } : { voice: json!.voice, input: json!.input }) });
      if (e.status !== 200) return new Response("no", { status: e.status });
      return form ? Response.json({ text: e.text, duration: 4 }) : new Response(WAV);
    }) as unknown as typeof fetch,
  };
  return e;
}

/** What an install that used every other service has saved; test-only keys. */
export const OLD_VAULT: Readonly<Record<string, string>> = {
  "speech-key-openai": "a".repeat(24), "speech-key-openrouter": "o".repeat(24), "speech-key-groq": "g".repeat(24), "tts-token": "t".repeat(24),
};
export const oldConfig = (over: object = {}) => ({
  ownerLanguage: "Indonesian",
  voice: { enabled: true, baseUrl: "https://voice.example.invalid/v1", model: "tts-1", voice: "F3" },
  speech: {
    auto: false, listen: ["openrouter", "openai"], speak: ["server", "openrouter"], primary: { listen: "openrouter", speak: "server" }, live: "openai", customOpen: true, monthlyCapUsd: 5,
    models: { listen: { openai: "whisper-1", server: "my-whisper" }, speak: { openai: "tts-1" } }, voices: { openai: "nova" },
    baseUrls: { openai: "https://openai.example.invalid/v1", openrouter: "https://openrouter.example.invalid/v1" },
  },
  ...over,
}) as unknown as Config;
