import { managersSettings } from "../config/config.managers.ts";
import type { Config } from "../config/config.store.ts";
import type { Setting } from "../control/config.settings.ts";
import { pickLang } from "../telegram/telegram.lang.ts";
import { noAddress, voiceSettings } from "../voice/voice.config.ts";
import { choseHere } from "./local/local.here.ts";
import { ADDRESS_SETTINGS } from "./speech.address.ts";
import { canDo, isProviderId, providerIds, RETIRED_PROVIDER, SPEECH_PROVIDERS } from "./speech.catalog.ts";
import { otherLanguage } from "./speech.languages.ts";
import { LIVE_SETTINGS } from "./speech.live.config.ts";
import { cachedStats, type RoleStats, rankOrder } from "./speech.rank.ts";
import type { SpeechChoice, SpeechProviderId, SpeechRole } from "./speech.types.ts";

export { ownLang } from "./speech.own.lang.ts";

// Speech provider order (config.json `speech`). `auto` (absent = true) picks the order from the usage ledger
// (speech.rank.ts); otherwise the owner's two saved lists ("My order") are used: the order is the priority, and an id
// missing from a list means that role is off for it. The owner's first choice per role (`primary`) goes before either.
// This computer (local.here.ts) is first where it is chosen or no service can be called, so all works with no key saved; chosen,
// it is alone. Custom only listens with a chosen model.
// OpenRouter comes before OpenAI, so an install with an OpenRouter key keeps what it uses. A provider that is gone
// (RETIRED_PROVIDER) is dropped from every list and choice. Read fresh on every load; nothing is written back.

export type SpeechOrder = Record<SpeechRole, SpeechProviderId[]>;
export interface SpeechSettings extends SpeechOrder {
  auto: boolean;
}

const BUILT_IN_ORDER: Readonly<SpeechOrder> = { listen: ["openrouter", "openai", "local"], speak: ["server", "openrouter", "openai", "local"] };
export const SPEECH_DEFAULTS: Readonly<SpeechOrder> = {
  get listen() { return BUILT_IN_ORDER.listen.filter(isProviderId); },
  get speak() { return BUILT_IN_ORDER.speak.filter(isProviderId); },
};
export const SPEECH_AUTO_DEFAULT = true;
/** A model or voice setting with this value lets the provider's list decide. */
export const AUTO = "auto";
/** Providers that can pick a model per role (Custom speaking keeps voice.model). */
const MODEL_KEYS: Readonly<Record<SpeechRole, readonly SpeechProviderId[]>> = { listen: ["openai", "openrouter", "server"], speak: ["openai", "openrouter"] };
const VOICE_KEYS: readonly SpeechProviderId[] = ["openai", "openrouter"];
const VALUE_MAX = 128;

/** The ids of `raw` that can do `role`, first occurrence only; an empty or broken list reads as the default. */
function orderOf(raw: unknown, role: SpeechRole): SpeechProviderId[] {
  const ids = Array.isArray(raw) ? [...new Set(raw.filter(isProviderId).filter((id) => canDo(id, role)))] : [];
  return ids.length ? ids : [...SPEECH_DEFAULTS[role]];
}

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
/** A chosen model or voice; null when absent, "auto" or unreadable. */
const named = (v: unknown): string | null => (typeof v === "string" && v.trim() && v.trim() !== AUTO && v.length <= VALUE_MAX ? v.trim() : null);

/** speech.auto: anything but an explicit false is on. */
export const speechAuto = (c: Config): boolean => (typeof c.speech?.auto === "boolean" ? c.speech.auto : SPEECH_AUTO_DEFAULT);
/** speech.customOpen: Custom needs no key (no Authorization header). */
export const customOpen = (c: Pick<Config, "speech">): boolean => c.speech?.customOpen === true;
/** speech.livePreview: show spoken words in the chat box while recording; anything but an explicit false is on. */
export const livePreview = (c: Config): boolean => c.speech?.livePreview !== false;
/** speech.bargeIn: talking over a spoken reply in conversation mode cuts it (T-877); anything but an explicit false is on. */
export const bargeIn = (c: Config): boolean => c.speech?.bargeIn !== false;
/** speech.endOnLeave: hiding the dashboard's tab ends a conversation (T-913); off unless saved true. */
export const endOnLeave = (c: Config): boolean => c.speech?.endOnLeave === true;

/** The conversation's sound cues (src/web/lib/cue.sets.ts): one set for all, and a per-cue override ("default" follows the set). */
export const CUE_SET_VALUES = ["robot", "soft", "off"] as const;
export const CUE_OVERRIDE_VALUES = ["default", ...CUE_SET_VALUES] as const;
const CUE_NAMES = ["turn", "sent", "pause", "resume"] as const;
const CUE_WHAT: Record<(typeof CUE_NAMES)[number], string> = { turn: "your turn to speak", sent: "your words were sent", pause: "stopped listening (manager jeda)", resume: "listening again" };
const cueValue = (c: Config, key: string, values: readonly string[], fallback: string): string => {
  const v = rec(c.speech?.cues)[key];
  return typeof v === "string" && values.includes(v) ? v : fallback;
};
/** speech.cues.set: robot unless set to soft or off. */
export const cueSet = (c: Config): string => cueValue(c, "set", CUE_SET_VALUES, "robot");

/** The owner's choice for `role`: first provider (null = Automatic), models and voices per provider (absent = automatic). */
export function choiceOf(c: Config, role: SpeechRole): SpeechChoice {
  const p = rec(c.speech?.primary)[role];
  const primary = isProviderId(p) && canDo(p, role) ? p : null;
  const models: SpeechChoice["models"] = {};
  const voices: SpeechChoice["voices"] = {};
  const rawModels = rec(rec(c.speech?.models)[role]);
  for (const id of MODEL_KEYS[role]) {
    const m = named(rawModels[id]);
    if (m) models[id] = m;
  }
  if (role === "speak") {
    const v = voiceSettings(c);
    if (named(v.model)) models.server = v.model;
    if (named(v.voice)) voices.server = v.voice;
    const rawVoices = rec(c.speech?.voices);
    for (const id of VOICE_KEYS) {
      const name = named(rawVoices[id]);
      if (name) voices[id] = name;
    }
  }
  return { primary, models, voices };
}

/** The spoken language: voice.lang's primary tag, else the owner's language. */
export function speakLang(c: Config): string {
  const tag = voiceSettings(c).lang?.trim().toLowerCase().split(/[-_]/)[0] ?? "";
  const owner = managersSettings(c).settings.ownerLanguage;
  return /^[a-z]{2,3}$/.test(tag) ? tag : otherLanguage(owner) ?? pickLang(owner, "");
}

/** Whether `id` may stay in `role`'s list: Custom listens with a chosen model or as the owner's first choice (it still needs a listening model to pick one). */
const allowed = (id: SpeechProviderId, role: SpeechRole, choice: SpeechChoice): boolean =>
  role !== "listen" || id !== "server" || choice.primary === id || choice.models.server !== undefined;

/**
 * `list` with the first choice in front and the providers that may not do the role removed. This computer chosen is alone, also
 * where it can't run: nothing leaves it.
 */
function effective(c: Config, role: SpeechRole, list: readonly SpeechProviderId[]): SpeechProviderId[] {
  if (choseHere(c, role)) return ["local"];
  const choice = choiceOf(c, role);
  const ids = choice.primary ? [choice.primary, ...list.filter((id) => id !== choice.primary)] : list;
  return ids.filter((id) => allowed(id, role, choice));
}

/**
 * This computer is really asked first: chosen; or nothing chosen and no service of the list can be called (`called`: it has its
 * key); or, with the owner's own order, nothing chosen and it stands before every service that can be.
 */
export function hereFirst(c: Config, role: SpeechRole, called: (id: SpeechProviderId) => boolean, order: readonly SpeechProviderId[] = speechSettings(c)[role]): boolean {
  if (choseHere(c, role)) return true;
  if (choiceOf(c, role).primary) return false;
  const usable = (id: SpeechProviderId) => id !== "local" && called(id) && !(id === "server" && noAddress(voiceSettings(c)));
  if (!speechAuto(c)) return order.find((id) => id === "local" || usable(id)) === "local";
  return order.includes("local") && !order.some(usable);
}

/** What an install that used the retired provider is told while nothing else can listen or speak. */
export const RETIRED_NOTICE = `${RETIRED_PROVIDER.name} is no longer supported. Add an OpenAI or OpenRouter key.`;
/** True when a saved list or choice still names the retired provider. */
export function namesRetired(c: Config): boolean {
  const s = c.speech ?? {};
  const roles: SpeechRole[] = ["listen", "speak"];
  return roles.some((r) => (Array.isArray(s[r]) && s[r].includes(RETIRED_PROVIDER.id)) || rec(s.primary)[r] === RETIRED_PROVIDER.id || RETIRED_PROVIDER.id in rec(rec(s.models)[r]))
    || RETIRED_PROVIDER.id in rec(s.voices);
}

/** The owner's saved lists ("My order"), whether or not they are in use. */
export const savedOrder = (c: Config): SpeechOrder => ({ listen: orderOf(c.speech?.listen, "listen"), speak: orderOf(c.speech?.speak, "speak") });

/**
 * The lists in effect: the automatic order when speech.auto is on (from `stats`, default the per-process ledger cache), else
 * the saved one; the first choice goes first either way. With nothing chosen the automatic order has this computer last, so a
 * service that can be called goes before it.
 */
export function speechSettings(c: Config, stats?: (id: SpeechProviderId, role: SpeechRole) => RoleStats | undefined): SpeechSettings {
  if (!speechAuto(c)) {
    const saved = savedOrder(c);
    return { listen: effective(c, "listen", saved.listen), speak: effective(c, "speak", saved.speak), auto: false };
  }
  const of = stats ?? cachedStats(c);
  const ranked = (role: SpeechRole) => {
    const ids = rankOrder(role, (id) => of(id, role));
    return effective(c, role, choiceOf(c, role).primary ? ids : ids.sort((a, b) => Number(a === "local") - Number(b === "local")));
  };
  return { listen: ranked("listen"), speak: ranked("speak"), auto: true };
}

const OWNER = "the dashboard's Settings › Speech providers";
const modelRow = (role: SpeechRole, id: SpeechProviderId): Setting => ({
  key: `speech.models.${role}.${id}`, type: "text", default: AUTO, applies: "now", ownerOnly: OWNER,
  summary: `${SPEECH_PROVIDERS[id].name}'s ${role === "listen" ? "listening" : "speaking"} model (auto = the recommended one${id === "server" ? "; Custom listens only when set" : ""})`,
  get: (c) => choiceOf(c, role).models[id] ?? AUTO,
});

/** Asked for each time: this computer may be able or not. */
const orderRow = (role: SpeechRole, what: string): Setting => ({
  key: `speech.${role}`, type: "list", applies: "now", ownerOnly: OWNER, get: (c) => savedOrder(c)[role],
  get values() { return providerIds(); },
  get default() { return SPEECH_DEFAULTS[role]; },
  get summary() { return `Your order for ${what}, first tried first (${SPEECH_DEFAULTS[role].map((id) => (id === "local" ? "this computer" : id)).join(", ")}); used when speech.auto is off`; },
});

/** Settings table rows for `config list|get|set`. Owner-only: the order decides where the owner's audio and keys go. */
export const SPEECH_SETTINGS: readonly Setting[] = [
  { key: "speech.auto", type: "bool", default: SPEECH_AUTO_DEFAULT, summary: "Pick the provider order automatically (working, free and fast first); off = use speech.listen and speech.speak as saved", applies: "now", ownerOnly: OWNER, get: speechAuto },
  orderRow("listen", "turning voice into text"),
  orderRow("speak", "speaking updates"),
  ...(["listen", "speak"] as const).map((role): Setting => ({
    key: `speech.primary.${role}`, type: "text", get values() { return providerIds(); }, nullable: true, default: null, applies: "now", ownerOnly: OWNER,
    summary: `First provider for ${role === "listen" ? "listening" : "speaking"} (none = Automatic); the rest of the list takes over when it fails`,
    get: (c) => choiceOf(c, role).primary,
  })),
  ...MODEL_KEYS.listen.map((id) => modelRow("listen", id)),
  ...MODEL_KEYS.speak.map((id) => modelRow("speak", id)),
  ...VOICE_KEYS.map((id): Setting => ({
    key: `speech.voices.${id}`, type: "text", default: AUTO, applies: "now", ownerOnly: OWNER,
    summary: `${SPEECH_PROVIDERS[id].name}'s speaking voice (auto = one in the spoken language)`, get: (c) => choiceOf(c, "speak").voices[id] ?? AUTO,
  })),
  ...ADDRESS_SETTINGS,
  { key: "speech.customOpen", type: "bool", default: false, summary: "Custom needs no key: no Authorization header is sent", applies: "now", ownerOnly: OWNER, get: customOpen },
  { key: "speech.livePreview", type: "bool", default: true, summary: "Show the words you say in the chat box while you speak (the browser's own speech recognition; where that is missing or fails, a short preview from your listening provider every few seconds while you speak; the final text still comes from your listening provider)", applies: "now", get: livePreview },
  ...LIVE_SETTINGS,
  { key: "speech.bargeIn", type: "bool", default: true, summary: "Interrupt by talking: in conversation mode the mic stays open while a reply is spoken, and talking over it stops the reply and listens to you", applies: "now", get: bargeIn },
  { key: "speech.endOnLeave", type: "bool", default: false, summary: "End conversation when I leave the tab: switching to another tab or window ends a conversation instead of letting it keep talking and listening", applies: "now", get: endOnLeave },
  { key: "speech.cues.set", type: "text", values: CUE_SET_VALUES, default: "robot", summary: "Sound cues of conversation mode: robot bleeps, soft tones, or off", applies: "now", get: cueSet },
  ...CUE_NAMES.map((name): Setting => ({
    key: `speech.cues.${name}`, type: "text", values: CUE_OVERRIDE_VALUES, default: "default", applies: "now",
    summary: `Sound cue for ${CUE_WHAT[name]} (default = speech.cues.set)`, get: (c) => cueValue(c, name, CUE_OVERRIDE_VALUES, "default"),
  })),
];
