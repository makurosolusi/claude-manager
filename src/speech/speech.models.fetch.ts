import type { Config } from "../config/config.store.ts";
import { voiceSettings } from "../voice/voice.config.ts";
import { listVoiceInfo } from "../voice/voice.tts.ts";
import type { LocalFiles } from "./local/local.ready.ts";
import { providerAddress } from "./speech.address.ts";
import { providerBase, SPEECH_PROVIDERS } from "./speech.catalog.ts";
import { keyPrint } from "./speech.health.ts";
import { readJsonCapped, SpeechCallError, sendsKey, speechCall } from "./speech.http.ts";
import { providerKey } from "./speech.keys.ts";
import { LOCAL_MODELS } from "./speech.local.ts";
import { customAll, fromCustom, fromOpenRouter, fromOpenRouterAudio, isList, listOf, saidUses } from "./speech.models.ts";
import { fromOpenAi } from "./speech.openai.ts";
import type { ListedModel, ProviderList, SpeechModel, SpeechProviderId, SpeechRole } from "./speech.types.ts";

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
  /** API base per provider instead of the saved address (tests). */
  base?: Partial<Record<SpeechProviderId, string>>;
  fetch?: typeof fetch;
  now?: () => number;
  log?: (line: string) => void;
  /** The files of this computer, for its connection test (tests: never the network). */
  files?: LocalFiles;
}
export interface ProviderModels {
  models: SpeechModel[];
  list: ProviderList;
}

interface Entry {
  models: ListedModel[];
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

/** `json` when it is a model list, also an empty one; anything else is not an OpenAI-style server. */
function asList(json: unknown): unknown {
  if (!isList(json)) throw new SpeechCallError("server", "sent no model list");
  return json;
}
const optional = (what: string, d: ModelsDeps) => (err: unknown): null => {
  d.log?.(`speech: ${what} not read: ${err instanceof Error ? err.message : String(err)}`);
  return null;
};

async function fetchOpenRouter(role: SpeechRole, base: string, key: string, d: ModelsDeps): Promise<SpeechModel[]> {
  const kind = role === "listen" ? "transcription" : "speech";
  const audio = role === "listen" ? "transcriptions" : "speech";
  const [catalog, priced] = await Promise.all([getJson(`${base}/audio/${audio}/models`, key, d), getJson(`${base}/models?output_modalities=${kind}`, key, d)]);
  return fromOpenRouter(role, catalog, priced);
}

/** A provider's voice models, whatever their use, and the ids of every model it lists. */
export interface AllModels {
  models: ListedModel[];
  ids: string[];
}
const idsOf = (list: readonly { id?: unknown }[]): string[] => list.map((m) => m.id as string);

async function fetchOpenAi(base: string, key: string, d: ModelsDeps): Promise<AllModels> {
  const list = listOf(asList(await getJson(`${base}/models`, key, d)));
  return { models: fromOpenAi(list.map((m) => ({ id: m.id as string, uses: saidUses(m) }))), ids: idsOf(list) };
}

async function fetchAll(id: SpeechProviderId, base: string, key: string, d: ModelsDeps): Promise<AllModels> {
  if (id === "openai") return fetchOpenAi(base, key, d);
  if (id === "openrouter") {
    const [listen, speak, audio] = await Promise.all([
      fetchOpenRouter("listen", base, key, d), fetchOpenRouter("speak", base, key, d),
      getJson(`${base}/models?output_modalities=audio`, key, d).catch(optional("OpenRouter's audio models", d)),
    ]);
    const known = new Set([...listen, ...speak].map((m) => m.id));
    const models = [...listen, ...speak, ...fromOpenRouterAudio(audio).filter((m) => !known.has(m.id))];
    return { models, ids: idsOf(models) };
  }
  const list = asList(await getJson(`${base}/models`, key, d));
  const speech = await getJson(`${base}/audio/speech/models`, key, d).catch(optional("Custom's speech model list", d));
  return { models: customAll(list, speech), ids: idsOf(listOf(list)) };
}

async function fetchModels(id: SpeechProviderId, role: SpeechRole, base: string, key: string, d: ModelsDeps): Promise<ListedModel[]> {
  if (id === "openrouter") return fetchOpenRouter(role, base, key, d);
  if (id === "openai") return (await fetchOpenAi(base, key, d)).models.filter((m) => m.uses?.includes(role)).map((m) => ({ ...m, role }));
  const models = await getJson(`${base}/models`, key, d);
  if (role === "listen") return fromCustom(role, models, null, null);
  const speech = await getJson(`${base}/audio/speech/models`, key, d).catch(() => null); // optional: most servers have none
  const cfg = { baseUrl: base, model: voiceSettings(d.config).model, voice: voiceSettings(d.config).voice, lang: "", token: key };
  const voices = await listVoiceInfo(cfg, { fetch: d.fetch, timeoutMs: MODELS_TIMEOUT_MS }).catch(() => null);
  return fromCustom(role, models, speech, voices);
}

/** Where `id` is called and with which key: "" = no usable address, "" = no key saved. */
export async function accessOf(id: SpeechProviderId, d: ModelsDeps): Promise<{ base: string; key: string }> {
  const base = (d.base?.[id] ?? providerBase(id, d.config)).replace(/\/+$/, "");
  const saved = async () => { const key = await d.key(id); return sendsKey(key) ? key : null; };
  return { base, key: (await providerKey(id, d.config, saved)) ?? "" };
}
type Kind = SpeechRole | "all";
const cacheKeyOf = (id: SpeechProviderId, kind: Kind, base: string, key: string): string => `${id}|${kind}|${base}|${sendsKey(key) ? keyPrint(key) : ""}|${key ? "" : "anon"}`;

/** Every model of `id`, asked now (never from the cache), the voice models kept for the lists; throws `SpeechCallError`. */
export async function readAllModels(id: SpeechProviderId, base: string, key: string, d: ModelsDeps): Promise<AllModels> {
  const now = (d.now ?? Date.now)();
  const all = await fetchAll(id, base, key, d);
  remember(cacheKeyOf(id, "all", base, key), { models: all.models, at: now, tried: now });
  return all;
}

const isRole = (role: SpeechRole) => (m: ListedModel): m is SpeechModel => m.role === role;
/**
 * Provider `id`'s models of `role`. Without a key OpenRouter shows its public list as `needs-key`; OpenAI and Custom list
 * nothing then (Custom unless speech.customOpen). A failure serves the last good list as `stale`. This computer's are known, not asked.
 */
export async function providerModels(id: SpeechProviderId, role: SpeechRole, d: ModelsDeps, o: { refresh?: boolean } = {}): Promise<ProviderModels> {
  const r = await listModels(id, role, d, o);
  return { models: r.models.filter(isRole(role)), list: r.list };
}

/** As `providerModels`, for every voice model of `id` (`all`) or one role's. */
export async function listModels(id: SpeechProviderId, role: Kind, d: ModelsDeps, o: { refresh?: boolean } = {}): Promise<{ models: ListedModel[]; list: ProviderList }> {
  if (id === "local") return { models: LOCAL_MODELS.filter((m) => role === "all" || m.role === role), list: { id, state: "ok", fetchedAt: null } };
  const now = (d.now ?? Date.now)();
  const at = (t: number | null) => (t === null ? null : new Date(t).toISOString());
  const { base, key } = await accessOf(id, d);
  if (!base) return { models: [], list: { id, state: "no-address", fetchedAt: null, why: providerAddress(id, d.config).problem ?? undefined } };
  const needsKey = !key;
  if (needsKey && id !== "openrouter") return { models: [], list: { id, state: "needs-key", fetchedAt: null } };
  const cacheKey = cacheKeyOf(id, role, base, key);
  const hit = cache.get(cacheKey);
  const state = (s: ProviderList["state"]) => (needsKey ? "needs-key" : s);
  if (hit && now - hit.at < MODELS_FRESH_MS && (!o.refresh || now - hit.tried < MODELS_REFRESH_MS)) return { models: hit.models, list: { id, state: state("ok"), fetchedAt: at(hit.at) } };
  try {
    const models = role === "all" ? (await fetchAll(id, base, key, d)).models : await fetchModels(id, role, base, key, d);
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
