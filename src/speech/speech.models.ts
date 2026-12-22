import { FALLBACK_VOICES } from "../voice/voice.config.ts";
import { genderFromName } from "../voice/voice.tts.ts";
import type { VoiceInfo } from "../voice/voice.types.ts";
import type { ModelPrice, SpeechModel, SpeechProviderId, SpeechRole, SpeechVoice } from "./speech.types.ts";
import { knownLanguages, knownVoice } from "./speech.voices.known.ts";

// Model lists per provider and role, parsed from what each provider answers into one shape (SpeechModel): languages,
// voices and a price. Every parser is pure and capped (LIST_CAPS); anything unreadable is dropped, never guessed.
//
// OpenRouter (checked 2026-12-21 against GET /api/v1/models?output_modalities=speech|transcription and
// /api/v1/audio/{speech,transcriptions}/models, both answer without a key; fixtures in test/fixtures/speech):
// - speaking: `pricing.prompt` is USD per input character (MAI-Voice-2.1-Flash "0.000015" = $15 per 1M characters);
//   a non-zero `pricing.completion` is USD per audio output token (Gemini Flash TTS "0.00001" = $10 per 1M audio tokens).
// - listening: `pricing.prompt` is USD per second of audio (Whisper-1 "0.0001"); a non-zero `pricing.completion` means
//   token pricing, whose unit is not documented, so it reads "Price not listed".
// - voices are `output_modalities[].supported_parameters.voice.values`; a voice's language comes from a BCP-47 prefix of
//   its id (`id-ID-Harper:MAI-Voice-2.1-Flash`). OpenRouter documents a per-model `languages` list, read from the model
//   or its `endpoints` when present; none was sent on 2026-12-22 (fixtures and a live GET), so the curated family list
//   of speech.voices.known.ts fills in, else null.

export const LIST_CAPS = { models: 300, voices: 400, chars: 128, languages: 100 } as const;
/** A per-second listening price above this ($36 per hour) is not a per-second price: it reads "Price not listed". */
const PER_SECOND_MAX_USD = 0.01;
const MILLION = 1_000_000;

export interface KnownModel {
  role: SpeechRole;
  name: string;
  price: ModelPrice;
  languages: string[] | null;
  voices: readonly [id: string, gender: "female" | "male"][];
  format?: "mp3" | "wav";
  maxChars?: number;
}

/**
 * Groq lists no prices or modalities (GET /openai/v1/models), so they are built in (Dec 2026):
 * https://groq.com/pricing, https://console.groq.com/docs/speech-to-text, https://console.groq.com/docs/text-to-speech/orpheus
 * Orpheus answers wav only and takes at most 200 characters a call. The Arabic model's voice names are not verified.
 */
export const GROQ_KNOWN: Readonly<Record<string, KnownModel>> = {
  "whisper-large-v3-turbo": { role: "listen", name: "Whisper Large v3 Turbo", price: { usd: 0.04, unit: "audio-hour", minSeconds: 10, freeTier: true }, languages: null, voices: [] },
  "whisper-large-v3": { role: "listen", name: "Whisper Large v3", price: { usd: 0.111, unit: "audio-hour", minSeconds: 10, freeTier: true }, languages: null, voices: [] },
  "canopylabs/orpheus-v1-english": {
    role: "speak", name: "Orpheus English", price: { usd: 22, unit: "mchar", freeTier: true }, languages: ["en"], format: "wav", maxChars: 200,
    voices: [["autumn", "female"], ["diana", "female"], ["hannah", "female"], ["austin", "male"], ["daniel", "male"], ["troy", "male"]],
  },
  "canopylabs/orpheus-arabic-saudi": { role: "speak", name: "Orpheus Arabic (Saudi)", price: { usd: 40, unit: "mchar", freeTier: true }, languages: ["ar"], format: "wav", maxChars: 200, voices: [] },
};
export const GROQ_PRICES_AS_OF = "Dec 2026";

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() && v.length <= LIST_CAPS.chars ? v.trim() : null);
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
/** The `data` array of an OpenAI-style list, or the array itself. */
export const listOf = (json: unknown): Record<string, unknown>[] =>
  (Array.isArray(json) ? json : Array.isArray(rec(json).data) ? (rec(json).data as unknown[]) : []).filter((m) => str(rec(m).id) !== null).map(rec);

const LANGS = new Intl.DisplayNames(["en"], { type: "language" });
const langName = (tag: string): string => {
  try {
    return LANGS.of(tag) ?? tag;
  } catch {
    return tag; // not a language tag Intl knows: show it as is
  }
};
const BCP47 = /^([a-z]{2,3})-([A-Z]{2})-([^:]+)(?::.*)?$/;

/** Gender from words in a voice name (female/girl/woman, male/boy/gentleman), else from F1/M1 naming. */
const genderOf = (id: string): SpeechVoice["gender"] =>
  /female|girl|woman/i.test(id) ? "female" : /male|boy|gentleman/i.test(id) ? "male" : genderFromName(id);

/**
 * One voice with a readable label: "en-US-Harper:MAI-Voice-2.1-Flash" is "Harper · English (US)" (lang "en", name
 * "Harper"), "F1" is "Female 1". `lang` and `gender` are what the provider said, null = unknown; with `model` the curated
 * tables (knownVoice) fill in name, gender and style. A curated `lang` is not applied: it would make a model fit a language
 * and so change the automatic pick (Kokoro would take English from MAI and split T-836's one speaker); see T-915.
 */
export function voiceOf(id: string, lang: string | null, gender: SpeechVoice["gender"], model?: string): SpeechVoice {
  const k = model ? knownVoice(model, id) : {};
  const m = BCP47.exec(id);
  const g = gender ?? (k.gender !== undefined ? k.gender : genderOf(m ? m[3]! : id));
  const from = gender ? { from: "provider" as const } : k.from ? { from: k.from } : {};
  const extra = { ...(m || k.name ? { name: m ? m[3]! : k.name! } : {}), ...(k.style ? { style: k.style } : {}), ...from };
  if (m) return { id, label: `${m[3]} · ${langName(m[1]!)} (${m[2]})`, gender: g, lang: lang ?? m[1]!, ...extra };
  const fm = /^([fm])(\d*)$/i.exec(id);
  const label = fm ? `${fm[1]!.toLowerCase() === "f" ? "Female" : "Male"}${fm[2] ? ` ${fm[2]}` : ""}` : id;
  return { id, label, gender: g, lang: lang?.toLowerCase().split(/[-_]/)[0] ?? null, ...extra };
}

/** Lower-case primary tags of any `languages` arrays given (BCP-47 strings), null when none. */
function tagsOf(...lists: unknown[]): string[] | null {
  const tags = new Set<string>();
  for (const list of lists) if (Array.isArray(list)) for (const t of list) { const s = str(t); if (s) tags.add(s.toLowerCase().split(/[-_]/)[0]!); }
  return tags.size ? [...tags].slice(0, LIST_CAPS.languages) : null;
}

/** Languages of a voice list (their primary tags), null when none is tagged. */
const langsOf = (voices: readonly SpeechVoice[]): string[] | null => {
  const tags = [...new Set(voices.map((v) => v.lang).filter((v): v is string => v !== null))].slice(0, LIST_CAPS.languages);
  return tags.length ? tags : null;
};
/** "Microsoft AI: MAI-Voice-2.1-Flash" is "MAI-Voice-2.1-Flash". */
const shortName = (name: string | null, id: string): string => (name ?? id).replace(/^[^:]{1,40}:\s+/, "");
/** Six significant digits: drops float noise such as 0.99000000000001. */
const tidy = (n: number): number => Number(n.toPrecision(6));
const num = (v: unknown): number | null => {
  const n = typeof v === "string" && v.trim() ? Number(v) : typeof v === "number" ? v : NaN;
  return Number.isFinite(n) && n >= 0 ? n : null;
};

/** An OpenRouter `pricing` object as a price (see the header); null when it can't be read for sure. */
export function openRouterPrice(pricing: unknown, role: SpeechRole, id: string): ModelPrice | null {
  const p = rec(pricing);
  const prompt = num(p.prompt);
  const completion = num(p.completion);
  if (prompt === null || completion === null) return null;
  const free = id.endsWith(":free") ? { freeTier: true as const } : {};
  if (role === "speak") {
    if (completion > 0) return { usd: tidy(completion * MILLION), unit: "mtoken-audio", ...free };
    return { usd: tidy(prompt * MILLION), unit: "mchar", ...free };
  }
  if (completion > 0 || prompt > PER_SECOND_MAX_USD) return null;
  return { usd: tidy(prompt * 3600), unit: "audio-hour", ...free };
}

/** The voices of an OpenRouter audio-catalog entry. */
function openRouterVoices(m: Record<string, unknown>): { voices: SpeechVoice[]; formats: string[] | null } {
  const outs = Array.isArray(m.output_modalities) ? m.output_modalities.map(rec) : [];
  const params = rec(outs.find((o) => Array.isArray(rec(rec(o.supported_parameters).voice).values))?.supported_parameters ?? outs[0]?.supported_parameters);
  const ids = (Array.isArray(rec(params.voice).values) ? (rec(params.voice).values as unknown[]) : []).map(str).filter((v): v is string => v !== null);
  const formats = Array.isArray(rec(params.response_format).values) ? (rec(params.response_format).values as unknown[]).filter((v): v is string => typeof v === "string") : null;
  return { voices: [...new Set(ids)].slice(0, LIST_CAPS.voices).map((v) => voiceOf(v, null, null, str(m.id) ?? undefined)), formats };
}

/** The playable format of a format list: mp3, else wav; null when it offers neither (pcm only). */
const playable = (formats: string[] | null): "mp3" | "wav" | null => (!formats ? "mp3" : formats.includes("mp3") ? "mp3" : formats.includes("wav") ? "wav" : null);

/**
 * OpenRouter's models of `role`: the audio catalog (`/audio/{speech,transcriptions}/models`, with voices) joined on `id`
 * with the priced list (`/models?output_modalities=`). Either may be null; a model only in the priced list has no voices.
 * Speaking models that can only answer raw pcm are left out (nothing here can play them).
 */
export function fromOpenRouter(role: SpeechRole, audio: unknown, priced: unknown): SpeechModel[] {
  const prices = new Map(listOf(priced).map((m) => [m.id as string, m]));
  const base = audio ? listOf(audio) : [...prices.values()];
  const out: SpeechModel[] = [];
  for (const m of base) {
    const id = str(m.id)!;
    const p = prices.get(id);
    const { voices, formats } = role === "speak" ? openRouterVoices(m) : { voices: [], formats: null };
    const format = role === "speak" ? playable(formats) : null;
    if (role === "speak" && !format) continue;
    const endpoints = Array.isArray(m.endpoints) ? m.endpoints.map((e) => rec(e).languages) : [];
    const languages = tagsOf(m.languages, p?.languages, ...endpoints) ?? langsOf(voices) ?? knownLanguages(id);
    out.push({
      id, provider: "openrouter", role, name: shortName(str(m.name) ?? str(p?.name), id), languages, voices,
      price: p ? openRouterPrice(p.pricing, role, id) : null, source: "live", ...(format ? { format } : {}),
    });
    if (out.length >= LIST_CAPS.models) break;
  }
  return out;
}

const fromKnown = (provider: SpeechProviderId, id: string, k: KnownModel, source: SpeechModel["source"]): SpeechModel => ({
  id, provider, role: k.role, name: k.name, languages: k.languages ? [...k.languages] : null, voices: k.voices.map(([v, g]) => voiceOf(v, k.languages?.[0] ?? null, g, id)),
  price: { ...k.price }, source, ...(k.format ? { format: k.format } : {}), ...(k.maxChars ? { maxChars: k.maxChars } : {}),
});

/** Groq's models of `role` from GET /models (by id: whisper listens, orpheus/tts speaks), priced from GROQ_KNOWN. Null list = the built-in table. */
export function fromGroq(role: SpeechRole, json: unknown | null): SpeechModel[] {
  if (json === null) return Object.entries(GROQ_KNOWN).filter(([, k]) => k.role === role).map(([id, k]) => fromKnown("groq", id, k, "builtin"));
  const want = role === "listen" ? /whisper/i : /orpheus|tts/i;
  const out: SpeechModel[] = [];
  for (const m of listOf(json)) {
    const id = str(m.id)!;
    if (!want.test(id) || m.active === false) continue;
    const k = GROQ_KNOWN[id];
    out.push(k && k.role === role ? fromKnown("groq", id, k, "live") : { id, provider: "groq", role, name: id, languages: knownLanguages(id), voices: [], price: null, source: "live", ...(role === "speak" ? { format: "wav" as const } : {}) });
    if (out.length >= LIST_CAPS.models) break;
  }
  return out;
}

const LISTENS = /whisper|transcri|stt|asr/i;
const SPEAKS = /tts|speech|voice|supertonic/i;

/** Voices of one entry of a Custom `/audio/speech/models` list: strings or `{ id|voice_id|name, language, gender }`. */
function customVoices(m: Record<string, unknown>): SpeechVoice[] {
  const raw = Array.isArray(m.voices) ? m.voices : [];
  const model = str(m.id) ?? undefined;
  return raw.slice(0, LIST_CAPS.voices).flatMap((v): SpeechVoice[] => {
    const r = typeof v === "string" ? { id: v } : rec(v);
    const id = str(r.id) ?? str(r.voice_id) ?? str(r.name);
    if (!id) return [];
    const g = str(r.gender)?.toLowerCase();
    return [voiceOf(id, str(r.language) ?? str(r.lang) ?? str(r.locale), g === "female" || g === "f" ? "female" : g === "male" || g === "m" ? "male" : null, model)];
  });
}

/**
 * Custom's models of `role`: ids of `{base}/models` (whisper/transcri/stt/asr listen; tts/speech/voice/supertonic speak),
 * with voices from `{base}/audio/speech/models` when it answered, else `{base}/audio/voices` (`voiceInfo`). A model whose
 * only voices are the built-in FALLBACK_VOICES is marked `builtin`: the server did not list them.
 */
export function fromCustom(role: SpeechRole, models: unknown, speechModels: unknown | null, voiceInfo: readonly VoiceInfo[] | null): SpeechModel[] {
  const listed = new Map(listOf(speechModels).map((m) => [str(m.id)!, m]));
  const ids = [...new Set([...listOf(models).map((m) => str(m.id)!), ...listed.keys()])];
  const info = (voiceInfo ?? []).slice(0, LIST_CAPS.voices);
  const shared = (model: string) => info.map((v) => voiceOf(v.id, null, v.gender, model));
  const builtin = info.length > 0 && info.length === FALLBACK_VOICES.length && info.every((v, i) => v.id === FALLBACK_VOICES[i]);
  const out: SpeechModel[] = [];
  for (const id of ids) {
    const speaks = listed.has(id) || SPEAKS.test(id);
    if (role === "listen" ? !LISTENS.test(id) : !speaks || LISTENS.test(id)) continue;
    const own = listed.has(id) ? customVoices(listed.get(id)!) : [];
    const voices = role === "speak" ? (own.length ? own : shared(id)) : [];
    out.push({ id, provider: "server", role, name: id, languages: langsOf(voices) ?? knownLanguages(id), voices, price: null, source: role === "speak" && !own.length && builtin ? "builtin" : "live" });
    if (out.length >= LIST_CAPS.models) break;
  }
  return out;
}
