import type { ModelPrice, ModelsAnswer, SpeechModel, SpeechPickRef, SpeechProviderId, SpeechView, SpeechVoice } from "../../speech/speech.types.ts";
import { hourUsd, langName, rankModels } from "@/lib/speech.models.client.ts";

// Settings › Voice › Speaking › Voice gallery (pure): every speaking voice as a card, one card per person of a model (the
// same "Harper" in several languages is one card), filtered by search, gender, language, provider and price, and grouped
// by model best first (rankModels). The components draw it; nothing here fetches or plays.

export type GenderFilter = "any" | "female" | "male";
/** "cheap" = up to CHEAP_HOUR_USD per hour of speech; "free" = free, or a provider's free tier. */
export type PriceFilter = "any" | "cheap" | "free";
export interface GalleryFilters {
  q: string;
  gender: GenderFilter;
  /** A language tag the voice must speak; "" = any language. */
  lang: string;
  provider: SpeechProviderId | "all";
  price: PriceFilter;
}
/** The "Up to $1 per hour of speech" price chip. */
export const CHEAP_HOUR_USD = 1;
/** Model groups shown before "Show n more models". */
export const SHOW_GROUPS = 6;
/** Voices the compare tray holds. */
export const COMPARE_MAX = 3;
/** Voice names a closed group lists in its header ("Kore, Puck +28"). */
const PEEK_NAMES = 2;

/** A provider may be used: it has a key, or it is Custom with "No key needed". */
export const usableIn = (view: SpeechView, id: SpeechProviderId): boolean =>
  view.providers.some((p) => p.id === id && (p.keySaved || (p.id === "server" && !!view.custom?.open)));

/** The filters a gallery starts with: everything, in the spoken language. */
export const startFilters = (lang: string): GalleryFilters => ({ q: "", gender: "any", lang, provider: "all", price: "any" });

/** One voice (a person of one model) as the gallery shows it. `voice` is the id that is played and used. */
export interface VoiceCard {
  /** `provider|model|voice`: the preview and compare key. */
  key: string;
  id: SpeechProviderId;
  model: string;
  modelName: string;
  voice: string;
  name: string;
  gender: SpeechVoice["gender"];
  style: string | null;
  /** The languages this person speaks; null = many or unknown. */
  langs: string[] | null;
  price: ModelPrice | null;
  /** The provider has a key (or needs none). */
  usable: boolean;
  inUse: boolean;
  recommended: boolean;
}
export interface VoiceGroup {
  model: SpeechModel;
  cards: VoiceCard[];
  /** Starts open: the model in use or recommended, or a search or gender filter is active. */
  open: boolean;
  inUse: boolean;
  recommended: boolean;
  usable: boolean;
}

export const cardKey = (id: SpeechProviderId, model: string, voice: string): string => `${id}|${model}|${voice}`;

/** The languages of one voice: its own tag, else the model's list (null = many or unknown). */
export const voiceLangs = (v: SpeechVoice, m: SpeechModel): string[] | null => (v.lang ? [v.lang] : m.languages);

const ref = (r: SpeechPickRef | null, m: SpeechModel) => !!r && r.id === m.provider && r.model === m.id;
const personOf = (v: SpeechVoice) => `${(v.name ?? v.label).toLowerCase()}|${v.gender ?? ""}`;

/** True when the model's price passes the price filter. */
export function priceFits(m: SpeechModel, price: PriceFilter): boolean {
  if (price === "any") return true;
  const free = m.price?.usd === 0 || !!m.price?.freeTier || m.id.endsWith(":free");
  if (price === "free") return free;
  const hour = hourUsd(m.price);
  return free || (hour !== null && hour <= CHEAP_HOUR_USD);
}

/** One model's voices as cards, one per person: the variant played is the one in use or recommended, else the one in `prefer` languages. */
function cardsOf(m: SpeechModel, a: ModelsAnswer, prefer: readonly string[], usable: boolean): VoiceCard[] {
  const people = new Map<string, SpeechVoice[]>();
  for (const v of m.voices) people.set(personOf(v), [...(people.get(personOf(v)) ?? []), v]);
  return [...people.values()].map((vs) => {
    const has = (r: SpeechPickRef | null) => ref(r, m) && vs.some((v) => v.id === r!.voice);
    const pick = vs.find((v) => has(a.using) && v.id === a.using!.voice) ?? vs.find((v) => has(a.recommended) && v.id === a.recommended!.voice)
      ?? prefer.map((l) => vs.find((v) => v.lang === l)).find(Boolean) ?? vs[0]!;
    const langs = vs.some((v) => voiceLangs(v, m) === null) ? null : [...new Set(vs.flatMap((v) => voiceLangs(v, m) ?? []))];
    return {
      key: cardKey(m.provider, m.id, pick.id), id: m.provider, model: m.id, modelName: m.name, voice: pick.id, name: pick.name ?? pick.label,
      gender: pick.gender, style: vs.map((v) => v.style).find(Boolean) ?? null, langs, price: m.price, usable, inUse: has(a.using), recommended: has(a.recommended),
    };
  });
}

/** True when a card passes the search, gender and language filters. */
function cardFits(c: VoiceCard, f: GalleryFilters): boolean {
  if (f.gender !== "any" && c.gender !== f.gender) return false;
  if (f.lang && !(c.langs ?? []).includes(f.lang)) return false;
  const q = f.q.trim().toLowerCase();
  if (!q) return true;
  const words = [c.name, c.voice, c.style, c.gender, c.modelName, c.model, c.id, ...(c.langs ?? []).map(langName)];
  return words.some((w) => !!w && w.toLowerCase().includes(q));
}

/** The gallery: speaking models with at least one voice that passes `filters`, in use and recommended first, then best first. */
export function galleryOf(a: ModelsAnswer, filters: GalleryFilters, usable: (id: SpeechProviderId) => boolean): { groups: VoiceGroup[]; count: number } {
  const prefer = [filters.lang, a.lang].filter(Boolean);
  const speaking = a.models.filter((m) => m.role === "speak" && m.voices.length > 0);
  const fit = (m: SpeechModel) => !a.lang || m.voices.some((v) => (voiceLangs(v, m) ?? []).includes(a.lang));
  const pinned = (m: SpeechModel) => (ref(a.using, m) ? 0 : ref(a.recommended, m) ? 1 : 2);
  const ranked = rankModels(speaking, fit).sort((x, y) => pinned(x) - pinned(y)); // a stable sort keeps the rank within each tier
  const busy = !!filters.q.trim() || filters.gender !== "any";
  const groups: VoiceGroup[] = [];
  for (const m of ranked) {
    if (filters.provider !== "all" && m.provider !== filters.provider) continue;
    if (!priceFits(m, filters.price)) continue;
    const cards = cardsOf(m, a, prefer, usable(m.provider)).filter((c) => cardFits(c, filters));
    if (!cards.length) continue;
    cards.sort((x, y) => Number(y.inUse) - Number(x.inUse) || Number(y.recommended) - Number(x.recommended));
    const inUse = ref(a.using, m);
    const recommended = ref(a.recommended, m);
    groups.push({ model: m, cards, open: busy || inUse || recommended, inUse, recommended, usable: usable(m.provider) });
  }
  return { groups, count: groups.reduce((n, g) => n + g.cards.length, 0) };
}

/** "32 voices in 4 models", "1 voice in 1 model". */
export const countWords = (count: number, models: number): string =>
  `${count} voice${count === 1 ? "" : "s"} in ${models} model${models === 1 ? "" : "s"}`;

/** What a closed group lists: "Kore, Puck +28". */
export function peekWords(cards: readonly VoiceCard[]): string {
  const names = cards.slice(0, PEEK_NAMES).map((c) => c.name).join(", ");
  return cards.length > PEEK_NAMES ? `${names} +${cards.length - PEEK_NAMES}` : names;
}
