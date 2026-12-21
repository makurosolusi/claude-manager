import type { Config } from "../config/config.store.ts";
import { voiceSettings } from "../voice/voice.config.ts";
import { listVoiceInfo } from "../voice/voice.tts.ts";
import { NO_KEY, providerBase, SPEECH_PROVIDERS } from "./speech.catalog.ts";
import { customOpen } from "./speech.config.ts";
import { keyPrint } from "./speech.health.ts";
import { readJsonCapped, SpeechCallError, sendsKey, speechCall } from "./speech.http.ts";
import { fromCustom, fromGroq, fromOpenRouter } from "./speech.models.ts";
import type { ProviderList, SpeechModel, SpeechProviderId, SpeechRole } from "./speech.types.ts";

// A provider's live model list per role, kept in memory: fresh for a day, served as `stale` for up to a week when the
// provider stops answering. Requests refuse redirects, time out, and read at most MODELS_MAX_BYTES; the key goes only in
// the Authorization header (speechCall scrubs it from errors) and never into the cache key, a log or an answer.

export const MODELS_FRESH_MS = 24 * 3_600_000;
export const MODELS_STALE_MS = 7 * 24 * 3_600_000;
/** `refresh` refetches a list at most this often. */
export const MODELS_REFRESH_MS = 60_000;
export const MODELS_TIMEOUT_MS = 8_000;
export const MODELS_MAX_BYTES = 4_000_000;
export const MODELS_CACHE_MAX = 12;

export interface ModelsDeps {
  config: Config;
  /** The provider's saved key, null when none (the caller reads the vault). */
  key: (id: SpeechProviderId) => string | null | Promise<string | null>;
  /** API base per provider instead of the catalog's (tests). */
  base?: Partial<Record<SpeechProviderId, string>>;
  fetch?: typeof fetch;
  now?: () => number;
  log?: (line: string) => void;
}
export interface ProviderModels {
  models: SpeechModel[];
  list: ProviderList;
}

interface Entry {
  models: SpeechModel[];
  at: number;
  tried: number;
}
const cache = new Map<string, Entry>();
/** Forgets every list (tests, or a key change that should show at once). */
export const resetModelCache = (): void => cache.clear();

function remember(key: string, e: Entry): void {
  cache.delete(key);
  cache.set(key, e);
  while (cache.size > MODELS_CACHE_MAX) cache.delete(cache.keys().next().value!);
}

async function getJson(url: string, key: string, d: ModelsDeps): Promise<unknown> {
  const res = await speechCall(url, { method: "GET" }, key, { fetch: d.fetch, timeoutMs: MODELS_TIMEOUT_MS });
  const json = await readJsonCapped(res, MODELS_MAX_BYTES);
  if (json === null) throw new SpeechCallError("server", "sent a list that is too big or not JSON");
  return json;
}

async function fetchModels(id: SpeechProviderId, role: SpeechRole, base: string, key: string, d: ModelsDeps): Promise<SpeechModel[]> {
  if (id === "openrouter") {
    const kind = role === "listen" ? "transcription" : "speech";
    const audio = role === "listen" ? "transcriptions" : "speech";
    const [catalog, priced] = await Promise.all([getJson(`${base}/audio/${audio}/models`, key, d), getJson(`${base}/models?output_modalities=${kind}`, key, d)]);
    return fromOpenRouter(role, catalog, priced);
  }
  if (id === "groq") return fromGroq(role, await getJson(`${base}/models`, key, d));
  const models = await getJson(`${base}/models`, key, d);
  if (role === "listen") return fromCustom(role, models, null, null);
  const speech = await getJson(`${base}/audio/speech/models`, key, d).catch(() => null); // optional: most servers have none
  const cfg = { baseUrl: base, model: voiceSettings(d.config).model, voice: voiceSettings(d.config).voice, lang: "", token: key };
  const voices = await listVoiceInfo(cfg, { fetch: d.fetch, timeoutMs: MODELS_TIMEOUT_MS }).catch(() => null);
  return fromCustom(role, models, speech, voices);
}

/**
 * Provider `id`'s models of `role`. Without a key Groq shows its built-in table and OpenRouter its public list, both as
 * `needs-key`; Custom needs an address, and a key unless speech.customOpen. A failure serves the last good list as `stale`.
 */
export async function providerModels(id: SpeechProviderId, role: SpeechRole, d: ModelsDeps, o: { refresh?: boolean } = {}): Promise<ProviderModels> {
  const now = (d.now ?? Date.now)();
  const at = (t: number | null) => (t === null ? null : new Date(t).toISOString());
  const base = (d.base?.[id] ?? providerBase(id, d.config)).replace(/\/+$/, "");
  if (!base) return { models: [], list: { id, state: "no-address", fetchedAt: null, why: voiceSettings(d.config).addressProblem ?? undefined } };
  const saved = await d.key(id);
  const open = id === "server" && customOpen(d.config);
  const key = open ? NO_KEY : saved && sendsKey(saved) ? saved : "";
  const needsKey = !key;
  if (needsKey && id === "groq") return { models: fromGroq(role, null), list: { id, state: "needs-key", fetchedAt: null } };
  if (needsKey && id === "server") return { models: [], list: { id, state: "needs-key", fetchedAt: null } };
  const cacheKey = `${id}|${role}|${base}|${sendsKey(key) ? keyPrint(key) : ""}|${key ? "" : "anon"}`;
  const hit = cache.get(cacheKey);
  const state = (s: ProviderList["state"]) => (needsKey ? "needs-key" : s);
  if (hit && now - hit.at < MODELS_FRESH_MS && (!o.refresh || now - hit.tried < MODELS_REFRESH_MS)) return { models: hit.models, list: { id, state: state("ok"), fetchedAt: at(hit.at) } };
  try {
    const models = await fetchModels(id, role, base, key, d);
    remember(cacheKey, { models, at: now, tried: now });
    return { models, list: { id, state: state("ok"), fetchedAt: at(now) } };
  } catch (err) {
    const why = err instanceof SpeechCallError ? err.message : "could not be read";
    d.log?.(`speech: ${SPEECH_PROVIDERS[id].name} ${role} models not read: ${why}`);
    if (hit && now - hit.at < MODELS_STALE_MS) {
      remember(cacheKey, { ...hit, tried: now });
      return { models: hit.models, list: { id, state: "stale", fetchedAt: at(hit.at), why } };
    }
    return { models: [], list: { id, state: "failed", fetchedAt: null, why } };
  }
}
