import { useEffect, useState } from "react";
import type { ModelPrice, ModelsAnswer, ProviderModelsAnswer, SpeechModel, SpeechProviderId, SpeechRole, SpeechView, TryHeard, UseFilter } from "../../speech/speech.types.ts";
import { getSession, loadSession, sendJson } from "@/lib/api.write.ts";
import { fmtUsdExact } from "@/lib/format.ts";
import { sendAudio } from "@/lib/mic.record.ts";

// Client of the speech model routes (src/server/speech.models.api.ts) and the plain words of Settings › Voice › Listening and
// Speaking: prices, languages, costs and the Try it sentence.

export type { ModelPrice, ModelsAnswer, ProviderModelsAnswer, SpeechModel, TryHeard, UseFilter };
export const MODELS_API = "/api/speech/models";
const CHOICE_API = "/api/speech/choice";
const CUSTOM_API = "/api/speech/custom";
const TRY_LISTEN_API = "/api/speech/try/listen";
const TRY_SPEAK_API = "/api/speech/try/speak";
const PREVIEW_API = "/api/speech/preview";
/** Most bytes a Try listening clip may have (the server's TRY_AUDIO_MAX_BYTES). */
export const TRY_CLIP_MAX_BYTES = 2 * 1024 * 1024;
/** Most characters of a Try speaking sentence (the server's TRY_TEXT_MAX). */
export const TRY_TEXT_MAX = 300;
const ANY = "*";
const FORBIDDEN = 403;

export const TRY_SAY = {
  big: "That clip is over 2 MB; try a shorter one.",
  network: "The try did not reach the dashboard. Try again.",
} as const;

/** What a model does, in the owner's words, in the order the page shows them. */
export const USES: readonly UseFilter[] = ["listen", "speak", "live", "realtime", "other", "unknown"];
export const USE_LABEL: Readonly<Record<UseFilter, string>> = {
  listen: "Speech to text", speak: "Text to speech", live: "Live", realtime: "Realtime", other: "Other", unknown: "Unknown",
};
export const USE_HINT: Readonly<Record<UseFilter, string>> = {
  listen: "listens to you", speak: "speaks to you", live: "writes while you talk", realtime: "talks back and forth", other: "other voice work", unknown: "names that are not recognised",
};
/** "Speech to text (listens to you)" */
export const titleOfUse =(use: UseFilter): string => `${USE_LABEL[use]} (${USE_HINT[use]})`;

/** The default Try speaking sentence per language (shared with the server's preview). */
export { SAMPLE_TEXT, sampleText } from "../../speech/speech.voices.known.ts";

const pageToken = async () => (getSession() ?? (await loadSession())).token ?? "";
/** A fetch with the page token, asked once more after a 403 (the dashboard restarted with a new token). */
export async function withToken(run: (token: string) => Promise<Response>): Promise<Response> {
  const res = await run(await pageToken());
  if (res.status !== FORBIDDEN) return res;
  return run((await loadSession()).token ?? "");
}
export const errorOf = async (res: Response): Promise<{ error: string; code?: string }> => {
  const b = (await res.json().catch(() => null)) as { error?: unknown; code?: unknown } | null;
  const error = typeof b?.error === "string" ? b.error : `The try failed (${res.status}).`;
  return typeof b?.code === "string" ? { error, code: b.code } : { error };
};

async function readModels<T>(query: string, refresh: boolean, signal?: AbortSignal): Promise<T> {
  const url = `${MODELS_API}?${query}${refresh ? "&refresh=1" : ""}`;
  const res = await withToken((token) => fetch(url, { signal, cache: "no-store", headers: token ? { "X-CM-Token": token } : {} }));
  if (!res.ok) throw new Error(`GET ${MODELS_API} failed (${res.status}): ${(await errorOf(res)).error}`);
  return (await res.json()) as T;
}
/** GET /api/speech/models for `role`; `refresh` asks the providers again (at most once a minute each). */
export const getModels = (role: SpeechRole, refresh = false, signal?: AbortSignal): Promise<ModelsAnswer> => readModels(`role=${role}`, refresh, signal);
/** Exactly one provider's models of one use. */
export const getProviderModels = (provider: SpeechProviderId, use: UseFilter, refresh = false, signal?: AbortSignal): Promise<ProviderModelsAnswer> =>
  readModels(`provider=${provider}&use=${use}`, refresh, signal);

/** The models of `role`, re-read whenever `tick` changes (`refresh` then asks the providers again). */
export function useModels(role: SpeechRole, tick: number, refresh = false): { data: ModelsAnswer | undefined; error: Error | undefined; loading: boolean } {
  const [state, setState] = useState<{ data: ModelsAnswer | undefined; error: Error | undefined; loading: boolean }>({ data: undefined, error: undefined, loading: true });
  useEffect(() => {
    const ctrl = new AbortController();
    setState((s) => ({ ...s, loading: true }));
    getModels(role, refresh, ctrl.signal).then(
      (data) => setState({ data, error: undefined, loading: false }),
      (error: unknown) => { if (!ctrl.signal.aborted) setState((s) => ({ data: s.data, error: error instanceof Error ? error : new Error(String(error)), loading: false })); },
    );
    return () => ctrl.abort();
  }, [role, tick, refresh]);
  return state;
}

export interface ProviderModelsState { data: ProviderModelsAnswer | undefined; error: Error | undefined; loading: boolean }
/** `a` when it is about `provider` and `use`, else undefined: an answer that is still about the provider looked at before is never shown under the new one. */
export const answerFor = (a: ProviderModelsAnswer | undefined, provider: SpeechProviderId, use: UseFilter): ProviderModelsAnswer | undefined =>
  (a?.provider === provider && a.use === use ? a : undefined);
/** One provider's models of one use, re-read when either or `tick` changes. */
export function useProviderModels(provider: SpeechProviderId, use: UseFilter, tick: number): ProviderModelsState {
  const [state, setState] = useState<ProviderModelsState>({ data: undefined, error: undefined, loading: true });
  useEffect(() => {
    const ctrl = new AbortController();
    setState((s) => ({ data: s.data, error: undefined, loading: true }));
    getProviderModels(provider, use, false, ctrl.signal).then(
      (data) => setState({ data, error: undefined, loading: false }),
      (error: unknown) => { if (!ctrl.signal.aborted) setState((s) => ({ data: s.data, error: error instanceof Error ? error : new Error(String(error)), loading: false })); },
    );
    return () => ctrl.abort();
  }, [provider, use, tick]);
  return { ...state, data: answerFor(state.data, provider, use) };
}

/** What Try looks at. `model` and `voice` null = the provider's own pick. */
export interface TryPick { provider: SpeechProviderId; use: UseFilter; model: string | null; voice: string | null }
/** A change of the provider or the use forgets the model and voice; a change of the model forgets the voice. */
export function pickTry(p: TryPick, patch: Partial<TryPick>): TryPick {
  const next = { ...p, ...patch };
  const moved = next.provider !== p.provider || next.use !== p.use;
  if (moved) return { ...next, model: patch.model ?? null, voice: patch.voice ?? null };
  return next.model === p.model ? next : { ...next, voice: patch.voice ?? null };
}
/** The models Try offers (this provider's, best first) and the model and voice it would run. A name typed for a server that lists none counts as a model. */
export function tryTarget(answer: ProviderModelsAnswer | undefined, p: TryPick): { models: SpeechModel[]; model: SpeechModel | null; voice: string | null } {
  const a = answerFor(answer, p.provider, p.use);
  const role = p.use === "listen" || p.use === "speak" ? p.use : null;
  if (!a || !role) return { models: [], model: null, voice: null };
  const models = rankModels(a.models.flatMap((m) => (m.provider === p.provider && m.role === role ? [{ ...m, role }] : [])), (m) => fitsLang(m, a.lang));
  const typed: SpeechModel | null = !models.length && p.model ? { id: p.model, provider: p.provider, role, name: p.model, languages: null, voices: [], price: null, source: "live" } : null;
  const model = models.find((m) => m.id === p.model) ?? models.find((m) => m.id === a.pick?.model) ?? models[0] ?? typed;
  if (!model || role === "listen") return { models, model, voice: null };
  if (!model.voices.length) return { models, model, voice: p.voice };
  const has = (id: string | null | undefined) => model.voices.find((v) => v.id === id);
  const voice = has(p.voice) ?? (a.pick?.model === model.id ? has(a.pick.voice) : undefined) ?? model.voices.find((v) => v.lang === a.lang) ?? model.voices[0]!;
  return { models, model, voice: voice.id };
}

/** PUT /api/speech/choice: `primary` null = Automatic, undefined = unchanged; `model`/`voice` belong to `id` (default `primary`); "auto" = the list decides. */
export interface ChoiceBody { role: SpeechRole; primary?: SpeechProviderId | null; id?: SpeechProviderId; model?: string; voice?: string }
export const putChoice = (body: ChoiceBody) => sendJson<SpeechView>("PUT", CHOICE_API, body, ANY);
/** Custom needs no key (no Authorization header is sent). */
export const putCustomOpen = (open: boolean) => sendJson<SpeechView>("PUT", CUSTOM_API, { open }, ANY);

/** Where a Try listening clip goes, for `useMic({ url })`. */
export const tryListenUrl = (id: SpeechProviderId, model: string): string => `${TRY_LISTEN_API}?id=${encodeURIComponent(id)}&model=${encodeURIComponent(model)}`;

export type TryListenResult = TryHeard | { error: string; code?: string };
/** Sends a kept or uploaded clip to one model (a compare, or Upload a clip); over TRY_CLIP_MAX_BYTES is refused here. */
export async function tryListen(blob: Blob, mime: string, id: SpeechProviderId, model: string, seconds = 0): Promise<TryListenResult> {
  if (blob.size > TRY_CLIP_MAX_BYTES) return { error: TRY_SAY.big, code: "too-long" };
  const clip = blob.type === mime ? blob : new Blob([blob], { type: mime });
  const out = await sendAudio(clip, seconds, await pageToken().catch(() => ""), fetch, tryListenUrl(id, model));
  if ("error" in out) return out.code ? { error: out.error, code: out.code } : { error: out.error };
  return { text: out.text, id: out.via ?? id, model: out.model ?? model, ms: out.ms ?? 0, seconds: seconds > 0 ? seconds : null, usd: out.usd ?? null };
}

/** POSTs `body` as JSON with the page token; null when the request never reached the dashboard. */
export async function postJson(url: string, body: unknown, signal?: AbortSignal): Promise<Response | null> {
  try {
    return await withToken((token) => fetch(url, {
      method: "POST", signal,
      headers: { "If-Match": ANY, "Content-Type": "application/json", ...(token ? { "X-CM-Token": token } : {}) },
      body: JSON.stringify(body),
    }));
  } catch {
    return null; // the caller says TRY_SAY.network
  }
}
/** A number header ("x-speech-ms"); null when missing or not a number. */
const headerNum = (res: Response, h: string): number | null => {
  const v = res.headers.get(h);
  return v === null || v === "" || !Number.isFinite(Number(v)) ? null : Number(v);
};

/** A spoken try: an object URL of the audio (revoke it when done), how long it took and what it cost (null = unknown). */
export type TrySpoken = { url: string; ms: number | null; usd: number | null } | { error: string; code?: string };
export async function trySpeak(body: { id: SpeechProviderId; model: string; voice: string; text: string }): Promise<TrySpoken> {
  const res = await postJson(TRY_SPEAK_API, body);
  if (!res) return { error: TRY_SAY.network };
  if (!res.ok) return errorOf(res);
  return { url: URL.createObjectURL(await res.blob()), ms: headerNum(res, "x-speech-ms"), usd: headerNum(res, "x-speech-usd") };
}

/** A voice sample from POST /api/speech/preview (the server picks the sentence); `cached` = the server's stored copy, free. */
export type PreviewHeard = { url: string; cached: boolean; ms: number | null; usd: number | null } | { error: string; code?: string };
export async function previewVoice(body: { id: SpeechProviderId; model: string; voice: string }): Promise<PreviewHeard> {
  const res = await postJson(PREVIEW_API, { id: body.id, model: body.model, voice: body.voice });
  if (!res) return { error: TRY_SAY.network };
  if (!res.ok) return errorOf(res);
  const cached = res.headers.get("x-speech-cached") === "1";
  return { url: URL.createObjectURL(await res.blob()), cached, ms: headerNum(res, "x-speech-ms"), usd: headerNum(res, "x-speech-usd") };
}

/** "$0.04", "$0.111", "$15": up to 3 significant digits. */
const dollars = (usd: number) => `$${Number(usd.toPrecision(3))}`;
/** A model's price in plain words. */
export function priceWords(p: ModelPrice | null): string {
  if (!p) return "Price not listed";
  if (p.usd === 0) return "Free";
  if (p.unit === "audio-hour") return `${dollars(p.usd)} per hour of audio${p.minSeconds ? ` · min ${p.minSeconds} s` : ""}`;
  if (p.unit === "mchar") return `${dollars(p.usd)} per 1M characters`;
  return `${dollars(p.usd)} per 1M audio tokens`;
}

/** Speaking estimates assume this average speaking rate, in characters per second of speech. */
export const CHARS_PER_SECOND = 15;
const CHARS_PER_HOUR = CHARS_PER_SECOND * 3600;
/** A price per 1M characters or audio tokens at or above this is likely in the wrong unit: shown as "Check price", ranked last. */
export const SUSPECT_USD_PER_M = 100;

/** True when a per-1M price looks implausible for speech. */
export const checkPrice = (p: ModelPrice | null): boolean => !!p && p.unit !== "audio-hour" && p.usd >= SUSPECT_USD_PER_M;

/** Estimated dollars per hour of audio (listening) or speech (speaking); null for a token price, no price or a price to check. */
export function hourUsd(p: ModelPrice | null): number | null {
  if (!p || checkPrice(p)) return null;
  if (p.unit === "audio-hour") return p.usd;
  return p.unit === "mchar" ? (p.usd * CHARS_PER_HOUR) / 1_000_000 : null;
}

/** One plain estimate beside the raw price, to compare models: "≈ $0.81 per hour of speech"; "" when the raw price already is one. */
export function estimateWords(p: ModelPrice | null, role: SpeechRole): string {
  if (!p || p.usd === 0 || checkPrice(p) || p.unit === "audio-hour") return "";
  if (p.unit === "mtoken-audio") return "Price per audio token";
  return `≈ ${dollars(hourUsd(p)!)} per hour of ${role === "speak" ? "speech" : "audio"}`;
}

const isFreeVariant = (id: string) => id.endsWith(":free");
/** 0 a comparable price, 1 a token price, no price or a limited free variant, 2 a price to check. */
const priceClass = (m: SpeechModel) => (checkPrice(m.price) ? 2 : hourUsd(m.price) === null || isFreeVariant(m.id) ? 1 : 0);

/** Models best first: those that `fit` the language, then comparable prices cheapest first, then the rest, then prices to check. */
export function rankModels(models: readonly SpeechModel[], fit: (m: SpeechModel) => boolean): SpeechModel[] {
  return [...models].sort((a, b) => Number(fit(b)) - Number(fit(a)) || priceClass(a) - priceClass(b)
    || (hourUsd(a.price) ?? 0) - (hourUsd(b.price) ?? 0) || a.name.localeCompare(b.name));
}

/** True when a model serves `lang`: any language, the language listed, or (speaking) a voice in it. */
export const fitsLang = (m: SpeechModel, lang: string): boolean =>
  !lang || m.languages === null || m.languages.includes(lang) || m.voices.some((v) => v.lang === lang);

/** What one try costs, before it runs: `amount` is seconds of audio (listening) or characters (speaking). Null when the price can't say. */
export function tryUsd(m: Pick<SpeechModel, "price">, amount: number): number | null {
  const p = m.price;
  if (!p || checkPrice(p) || p.unit === "mtoken-audio") return p?.usd === 0 ? 0 : null;
  return p.unit === "audio-hour" ? (p.usd * Math.max(amount, p.minSeconds ?? 0)) / 3600 : (p.usd * amount) / 1_000_000;
}
/** The smallest cost a try names; anything under it reads "less than". */
const SMALLEST_USD = 0.0001;
/** "≈ $0.0004 for this try · $0.27 per hour of audio"; only the price list's words when the try can't be worked out. */
export function tryPriceWords(m: Pick<SpeechModel, "price">, amount: number): string {
  const usd = tryUsd(m, amount);
  const list = priceWords(m.price);
  return usd ? `${usd < SMALLEST_USD ? `less than $${SMALLEST_USD}` : `≈ $${Number(usd.toFixed(4))}`} for this try · ${list}` : list;
}

/** The day OpenAI shuts down its read-aloud models (its announcement, checked 2026-12-22). The page's one copy of this fact. */
export const OPENAI_SPEAK_END = "2027-01-06";
const RETIRING = /^(?:tts-1|tts-1-hd|gpt-4o-mini-tts)(?:-\d{4}(?:-\d{2}-\d{2})?)?$/;
/** True for an OpenAI speaking model that stops on OPENAI_SPEAK_END. */
export const isRetiring = (m: Pick<SpeechModel, "provider" | "id">): boolean => m.provider === "openai" && RETIRING.test(m.id);
export const RETIRING_NOTE = `OpenAI shuts down its read-aloud voices on ${new Intl.DateTimeFormat("en-GB", { dateStyle: "long", timeZone: "UTC" }).format(new Date(OPENAI_SPEAK_END))}. For a voice that stays, pick another provider.`;

/** The one model to start with when nothing is recommended yet (no key): the cheapest known price that fits the language. */
export function suggestModel(models: readonly SpeechModel[], fit: (m: SpeechModel) => boolean): SpeechModel | null {
  return rankModels(models.filter((m) => fit(m) && priceClass(m) === 0), fit)[0] ?? null;
}

/** "a" or "an" before a word, by its first letter: "an OpenRouter key", "a Custom key". */
export const article = (word: string): string => (/^[aeiou]/i.test(word) ? "an" : "a");

/** What one call cost: "$0.0001", "≈ $0.0010" when computed here, "free tier", or "cost not reported"; "free" for this computer (`here`). */
export function costWords(usd: number | null | undefined, o: { approx?: boolean; freeTier?: boolean; here?: boolean } = {}): string {
  if (o.here) return "free";
  if (usd === null || usd === undefined) return o.freeTier ? "free tier" : "cost not reported";
  if (usd === 0) return "free tier";
  return `${o.approx ? "≈ " : ""}${fmtUsdExact(usd)}`;
}

/** A language tag's English name ("id" -> "Indonesian"); the tag itself when unknown. */
export function langName(tag: string): string {
  try {
    const name = new Intl.DisplayNames(["en"], { type: "language" }).of(tag);
    return name && name !== tag ? name : tag;
  } catch {
    return tag;
  }
}

/** A model's languages against the owner's: "Many languages", "English only", "Speaks Indonesian", "3 languages, not Indonesian". */
export function langWords(m: Pick<SpeechModel, "languages" | "role">, lang: string): string {
  const langs = m.languages;
  if (langs === null) return "Many languages";
  if (lang && langs.includes(lang)) return `${m.role === "listen" ? "Understands" : "Speaks"} ${langName(lang)}`;
  if (langs.length === 1) return `${langName(langs[0]!)} only`;
  return `${langs.length} languages${lang ? `, not ${langName(lang)}` : ""}`;
}
