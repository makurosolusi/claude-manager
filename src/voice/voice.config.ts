import type { Config } from "../config/config.store.ts";
import type { Setting } from "../control/config.settings.ts";
import { assertUrlUsable } from "../feedback/feedback.config.ts";
import { otherLanguage } from "../speech/speech.languages.ts";

// Manager voice settings (config.json `voice`): a spoken summary of owner notices, in a dashboard tab or on this Mac, never on Telegram.
// A `voice.telegram` or `where: "telegram"` saved by an older version is ignored (that `where` reads as auto).

export const VOICE_WHERE = ["auto", "computer", "browser"] as const;
export type VoiceWhere = (typeof VOICE_WHERE)[number];

export interface VoiceSettings {
  enabled: boolean;
  where: VoiceWhere;
  /** Minutes without input at this Mac or the dashboard before the owner counts as away. */
  awayMin: number;
  /** Spoken updates per hour at most. */
  maxPerHour: number;
  /** Also speak while the owner is at this Mac or the dashboard. */
  whenPresent: boolean;
  baseUrl: string;
  model: string;
  voice: string;
  /** Language of the spoken text; null = the owner's language. */
  lang: string | null;
  /** The code of the managers' own language (`ownerLanguage`) when it is neither Indonesian nor English: what `lang` null follows. */
  ownerLang?: string;
  /** Set when a saved speech server address can't be used; the engine then contacts no server, so the key never goes to a default the owner did not pick. */
  addressProblem: string | null;
}

export { TTS_TOKEN_SECRET } from "../secrets/secrets.speech.names.ts";
export const VOICE_RANGES = { awayMin: [1, 120], maxPerHour: [1, 30] } as const;
/** Voice names offered when the server does not list its own. */
export const FALLBACK_VOICES: readonly string[] = ["F1", "F2", "F3", "F4", "F5", "M1", "M2", "M3", "M4", "M5"];
/** `voice.model` value that lets the engine pick a speech model the server lists. */
export const AUTO_MODEL = "auto";
/** The model used when "auto" finds none (or the server has no model list). */
export const DEFAULT_MODEL = "supertonic-3";

export const VOICE_DEFAULTS: VoiceSettings = {
  enabled: true,
  where: "auto",
  awayMin: 5,
  maxPerHour: 6,
  whenPresent: false,
  baseUrl: "", // no speech server is built in: the key only goes to an address the owner saved
  model: "auto",
  voice: "F1",
  lang: null,
  addressProblem: null,
};

const inRange = (v: unknown, [lo, hi]: readonly [number, number]): v is number => typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;
const text = (v: unknown, d: string): string => (typeof v === "string" && v.trim() ? v.trim() : d);

/** What Last problem says while the saved address can't be used. */
export const ADDRESS_PROBLEM_TEXT = "The speech server address can't be used; fix it under Speech server";

/** Why Custom can't be listed, previewed or tested before an address is saved. */
export const NO_ADDRESS_TEXT = "No speech server address is set; add it under Speech server";

/** Custom is not set up: no address saved (an unusable saved one is a problem instead). */
export const noAddress = (s: VoiceSettings): boolean => !s.baseUrl && !s.addressProblem;

/** The one rule for a speech server address, used by the saver and the reader: https, http only for localhost (127.0.0.1 too), no login in it, only localhost under test. Null = usable. */
export function addressRefusal(value: string): string | null {
  try {
    assertUrlUsable(value, "voice.baseUrl");
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : ADDRESS_PROBLEM_TEXT;
  }
}
const normalizeBase = (v: string): string => v.trim().replace(/\/+$/, "");

/** The effective settings: a saved value of the wrong shape reads as the default (except the address: only a missing one does); the URL has no trailing slash. */
export function voiceSettings(c: Config): VoiceSettings {
  const raw = c.voice ?? {};
  const D = VOICE_DEFAULTS;
  const base = typeof raw.baseUrl === "string" ? normalizeBase(raw.baseUrl) : "";
  const unusable = base !== "" && addressRefusal(base) !== null;
  const ownerLang = typeof c.ownerLanguage === "string" ? otherLanguage(c.ownerLanguage) : null;
  return {
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : D.enabled,
    where: (VOICE_WHERE as readonly unknown[]).includes(raw.where) ? (raw.where as VoiceWhere) : D.where,
    awayMin: inRange(raw.awayMin, VOICE_RANGES.awayMin) ? raw.awayMin : D.awayMin,
    maxPerHour: inRange(raw.maxPerHour, VOICE_RANGES.maxPerHour) ? raw.maxPerHour : D.maxPerHour,
    whenPresent: typeof raw.whenPresent === "boolean" ? raw.whenPresent : D.whenPresent,
    baseUrl: unusable ? "" : base, // an unusable address is not shown or kept: it may carry a login
    model: text(raw.model, D.model),
    voice: text(raw.voice, D.voice),
    lang: typeof raw.lang === "string" && raw.lang.trim() ? raw.lang.trim() : D.lang,
    ...(ownerLang ? { ownerLang } : {}),
    addressProblem: unusable ? ADDRESS_PROBLEM_TEXT : null,
  };
}

const OWNER = "the dashboard's Manager voice settings";

/** Settings table rows for `config list|get|set`. The URL, model and on/off are owner-only: the URL receives the token. */
export const VOICE_SETTINGS: readonly Setting[] = [
  { key: "voice.enabled", type: "bool", default: VOICE_DEFAULTS.enabled, summary: "Speak short updates for your notices (needs the speech server key, added in Settings › Voice › Manager voice)", applies: "now", ownerOnly: OWNER, get: (c) => voiceSettings(c).enabled },
  { key: "voice.where", type: "text", values: VOICE_WHERE, default: VOICE_DEFAULTS.where, summary: "Where updates are spoken when you are away: auto, computer (this Mac) or browser (a dashboard tab with sound on)", applies: "now", get: (c) => voiceSettings(c).where },
  { key: "voice.awayMin", type: "int", range: VOICE_RANGES.awayMin, default: VOICE_DEFAULTS.awayMin, summary: "Minutes without input before you count as away", applies: "now", get: (c) => voiceSettings(c).awayMin },
  { key: "voice.maxPerHour", type: "int", range: VOICE_RANGES.maxPerHour, default: VOICE_DEFAULTS.maxPerHour, summary: "Most spoken updates per hour", applies: "now", get: (c) => voiceSettings(c).maxPerHour },
  { key: "voice.whenPresent", type: "bool", default: VOICE_DEFAULTS.whenPresent, summary: "Speak updates even when you are using this computer or the dashboard (in a dashboard tab or on this Mac)", applies: "now", get: (c) => voiceSettings(c).whenPresent },
  { key: "voice.baseUrl", type: "text", default: VOICE_DEFAULTS.baseUrl, summary: "Speech server (OpenAI-style /audio/speech; the token is sent there)", applies: "now", ownerOnly: OWNER, check: async (v) => {
    const address = normalizeBase(v);
    const why = address ? addressRefusal(address) : null; // empty clears the address
    if (why) throw new Error(`The speech server address can't be used: ${why}`);
  }, get: (c) => voiceSettings(c).baseUrl },
  { key: "voice.model", type: "text", default: VOICE_DEFAULTS.model, summary: "Speech model; auto picks the speech model the server lists, else supertonic-3", applies: "now", ownerOnly: OWNER, get: (c) => voiceSettings(c).model },
  { key: "voice.voice", type: "text", default: VOICE_DEFAULTS.voice, summary: "Voice name", applies: "now", get: (c) => voiceSettings(c).voice },
  { key: "voice.lang", type: "text", nullable: true, default: null, summary: "Spoken language (none = your language)", applies: "now", get: (c) => voiceSettings(c).lang },
];
