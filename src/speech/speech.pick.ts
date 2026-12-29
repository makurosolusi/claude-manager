import type { Config } from "../config/config.store.ts";
import { voiceSettings } from "../voice/voice.config.ts";
import { SPEECH_PROVIDERS } from "./speech.catalog.ts";
import { choiceOf, ownLang, SPEECH_DEFAULTS } from "./speech.config.ts";
import { localListener, localSpeaker, localVoice } from "./speech.local.ts";
import { voiceOf } from "./speech.models.ts";
import { knownVoices, openAiPreferred } from "./speech.openai.ts";
import type { ModelPrice, SpeechModel, SpeechPickRef, SpeechProviderId, SpeechRole, SpeechVoice } from "./speech.types.ts";

// Which model and voice run: one pure `recommend` for the "Recommended" badge, the automatic choice at run time and the
// "Using" line, so what the screen says and what runs never differ. An explicit choice of the owner always wins.

export { choiceOf };

/** A provider's model for a call, with what the call needs to know about it. */
export interface ModelPick extends SpeechPickRef {
  price: ModelPrice | null;
  format?: "mp3" | "wav";
  maxChars?: number;
  /** The language a listening call must name; only this computer needs one. */
  lang?: string;
}

/** Ids preferred when prices tie (matched as the id's last part). */
const PREFERRED: Readonly<Record<SpeechRole, string>> = { listen: "whisper-large-v3-turbo", speak: "mai-voice-2.1-flash" };
const lastPart = (id: string) => id.slice(id.lastIndexOf("/") + 1);
const isFree = (id: string) => id.endsWith(":free");

/** The cost of a call: per hour bills at least `minSeconds`, per 1M characters bills `chars`; a token price, or an unknown length, is null. */
export function priceUsd(price: ModelPrice | null, use: { seconds?: number | null; chars?: number | null }): number | null {
  if (!price) return null;
  if (price.unit === "audio-hour") return use.seconds == null ? null : (Math.max(use.seconds, price.minSeconds ?? 0) / 3600) * price.usd;
  if (price.unit === "mchar") return use.chars == null ? null : (use.chars / 1_000_000) * price.usd;
  return null;
}

/** The speaker behind a voice id, without its language and model parts: "en-US-Grant:MAI-Voice-2.1-Flash" is "grant". */
const personaOf = (id: string): string => id.replace(/^[a-z]{2,3}-[A-Z]{2}-/, "").split(":")[0]!.toLowerCase();

/**
 * The voice tagged with `lang` whose speaker the model offers in the most languages (ties: by speaker name), so the
 * automatic voice stays the same person when the spoken language changes between replies; the first tagged voice when
 * no speaker repeats. T-836: "first voice per language" spoke Indonesian as id-ID-Grant and English as en-AU-Isla.
 */
function steadyVoice(m: SpeechModel, lang: string): SpeechVoice | undefined {
  const tagged = m.voices.filter((v) => v.lang === lang);
  const langs = new Map<string, Set<string>>();
  for (const v of m.voices) if (v.lang) langs.set(personaOf(v.id), (langs.get(personaOf(v.id)) ?? new Set()).add(v.lang));
  const reach = (v: SpeechVoice) => langs.get(personaOf(v.id))?.size ?? 0;
  const best = tagged.reduce<SpeechVoice | undefined>((a, v) => (!a || reach(v) > reach(a) || (reach(v) === reach(a) && personaOf(v.id) < personaOf(a.id)) ? v : a), undefined);
  return best && reach(best) > 1 ? best : tagged[0];
}

/**
 * The voice of a speaking model for `lang`: `prefer` when the model has it, else the tagged voice of `steadyVoice`; untagged
 * voices count when the model says it speaks `lang`, or when it is Custom with unknown languages (the owner's own server).
 */
export function voiceFor(m: SpeechModel, lang: string, prefer?: string): SpeechVoice | null {
  if (prefer) {
    const hit = m.voices.find((v) => v.id === prefer);
    if (hit) return hit;
  }
  const tagged = steadyVoice(m, lang);
  if (tagged) return tagged;
  const trusted = m.languages ? m.languages.includes(lang) : m.provider === "server";
  return trusted ? (m.voices.find((v) => v.lang === null) ?? null) : null;
}

/** The voices a Custom `model` is known to have: what its server lists, else OpenAI's for a model of its own; empty = not known. */
export function customVoices(model: string, list: readonly SpeechModel[] | null): SpeechVoice[] {
  const m = list?.find((x) => x.provider === "server" && x.role === "speak" && x.id === model);
  return m?.source === "live" && m.voices.length ? m.voices : (knownVoices(model)?.voices ?? []);
}
/**
 * The voice a Custom call really uses: `saved` when the model has it or its voices are not known, else one it has, for `lang` first,
 * of the same gender when that is known. The host and the page both ask here, so the page names what is heard.
 */
export function customVoice(model: string, saved: string, lang: string, list: readonly SpeechModel[] | null): string {
  const voices = customVoices(model, list);
  if (!voices.length || voices.some((v) => v.id === saved)) return saved;
  const fit = [voices.filter((v) => v.lang === lang), voices.filter((v) => v.lang === null), voices].find((x) => x.length)!;
  const { gender } = voiceOf(saved, null, null, model);
  return (fit.find((v) => gender !== null && v.gender === gender) ?? fit[0]!).id;
}

/** True when `m` can do `role` in `lang`: a listening model with unknown languages fits any. */
export const fits = (m: SpeechModel, role: SpeechRole, lang: string): boolean =>
  m.role === role && (role === "listen" ? m.languages === null || m.languages.includes(lang) : voiceFor(m, lang) !== null);

/** Price for sorting: per hour or per 1M characters as is; a token price or no price sorts last. */
const sortPrice = (m: SpeechModel): number => (m.price && m.price.unit !== "mtoken-audio" ? m.price.usd : Infinity);
/** A provider with a free tier costs nothing until its limit is hit. */
const freeTier = (id: SpeechProviderId): boolean => SPEECH_PROVIDERS[id].free === true;
const defaultPlace = (id: SpeechProviderId, role: SpeechRole): number => {
  const i = SPEECH_DEFAULTS[role].indexOf(id);
  return i < 0 ? SPEECH_DEFAULTS[role].length : i;
};

/**
 * The recommended model (and voice) of `role` in `lang` among the `ready` providers: this computer only when no other can, else Custom (own server), then a
 * provider's free tier (as the automatic order of speech.rank.ts ranks it, so the badge sits on what runs), then the
 * cheapest, then the preferred id, then the default provider order. Of OpenAI's models only its preferred one competes, also
 * when a Custom server lists nothing else (speech.openai.ts). `:free` variants are never recommended.
 */
export function recommend(models: readonly SpeechModel[], role: SpeechRole, lang: string, ready: readonly SpeechProviderId[]): SpeechPickRef | null {
  const able = models.filter((m) => ready.includes(m.provider) && !isFree(m.id) && fits(m, role, lang));
  const of = (id: SpeechProviderId) => able.filter((m) => m.provider === id);
  const ok = [...of("local"), ...of("openrouter"), ...openAiPreferred(of("server"), role), ...openAiPreferred(of("openai"), role)];
  ok.sort((a, b) =>
    Number(a.provider === "local") - Number(b.provider === "local") ||
    Number(b.provider === "server") - Number(a.provider === "server") ||
    Number(freeTier(b.provider)) - Number(freeTier(a.provider)) ||
    sortPrice(a) - sortPrice(b) ||
    Number(lastPart(b.id) === PREFERRED[role]) - Number(lastPart(a.id) === PREFERRED[role]) ||
    defaultPlace(a.provider, role) - defaultPlace(b.provider, role));
  const best = ok[0];
  if (!best) return null;
  const voice = role === "speak" ? voiceFor(best, lang)?.id : undefined;
  return { id: best.provider, model: best.id, ...(voice ? { voice } : {}) };
}

const asPick = (id: SpeechProviderId, model: string, m: SpeechModel | undefined, voice: string | undefined): ModelPick => ({
  id, model, ...(voice ? { voice } : {}), price: m?.price ?? null, ...(m?.format ? { format: m.format } : {}), ...(m?.maxChars ? { maxChars: m.maxChars } : {}),
});

/** This computer's model is a matter of the language alone; its voice is the one set for Custom when it has that. */
function localPick(c: Config, role: SpeechRole, lang: string): ModelPick | null {
  const m = role === "listen" ? localListener(lang) : localSpeaker(lang);
  if (!m) return null;
  return role === "listen" ? { ...asPick("local", m.id, m, undefined), lang } : asPick("local", m.id, m, localVoice(voiceSettings(c).voice));
}

/** False when `id` is this computer and it has no model for `role` in `lang` ("" = the owner's); of the others that is known only by asking. */
export const hasLang = (c: Config, id: SpeechProviderId, role: SpeechRole, lang: string): boolean => id !== "local" || localPick(c, role, lang || ownLang(c)) !== null;

/**
 * The model (and voice) provider `id` uses for `role` in `lang`. `list` is the provider's current models, null when it could
 * not be read. An explicit choice wins (trusted as is when the list is down); otherwise `recommend` within this provider;
 * with no list, the catalog's model. Null = this provider can't do it now (a speaker with no voice for `lang`, Custom
 * listening with no model chosen, this computer in a language it has no model for).
 */
export function pickFor(c: Config, id: SpeechProviderId, role: SpeechRole, lang: string, list: readonly SpeechModel[] | null): ModelPick | null {
  if (id === "local") return localPick(c, role, lang || ownLang(c));
  const choice = choiceOf(c, role);
  const model = choice.models[id];
  const voice = role === "speak" ? choice.voices[id] : undefined;
  const mine = list?.filter((m) => m.provider === id && m.role === role) ?? null;
  if (model) {
    const m = mine?.find((x) => x.id === model);
    if (role === "listen") return asPick(id, model, m, undefined);
    if (id === "server") return voice ? asPick(id, model, m, customVoice(model, voice, lang, mine)) : null;
    const v = m ? (voiceFor(m, lang, voice)?.id ?? (m.voices.length ? undefined : voice)) : voice;
    return v ? asPick(id, model, m, v) : null;
  }
  if (!mine) {
    const fallback = role === "listen" ? SPEECH_PROVIDERS[id].listenModel : undefined;
    return fallback ? asPick(id, fallback, undefined, undefined) : null;
  }
  const best = recommend(mine, role, lang, [id]);
  if (!best) return null;
  const m = mine.find((x) => x.id === best.model)!;
  if (id === "server" && voice) return asPick(id, best.model, m, customVoice(best.model, voice, lang, mine));
  return asPick(id, best.model, m, role === "speak" ? (voiceFor(m, lang, voice)?.id ?? best.voice) : undefined);
}
