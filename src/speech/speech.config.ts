import { managersSettings } from "../config/config.managers.ts";
import type { Config } from "../config/config.store.ts";
import type { Setting } from "../control/config.settings.ts";
import { pickLang } from "../telegram/telegram.lang.ts";
import { voiceSettings } from "../voice/voice.config.ts";
import { otherLanguage } from "./speech.languages.ts";
import type { SpeechChoice, SpeechProviderId, SpeechRole } from "./speech.types.ts";

export { ownLang } from "./speech.own.lang.ts";

// Speech settings (config.json `speech`). This computer listens and speaks by itself, always: what an older version saved about
// services (order, first choice, models, voices, addresses) is read by nobody and stays in the file as it is.

export type SpeechOrder = Record<SpeechRole, SpeechProviderId[]>;
export interface SpeechSettings extends SpeechOrder {
  auto: boolean;
}

/** Who listens and speaks, also where this computer can't: then nobody does. */
export const speechSettings = (_c: Config): SpeechSettings => ({ listen: ["local"], speak: ["local"], auto: true });

// Four stubs until stage B of docs/plans/voice-only-here-t2258.md, for its modules and for a dashboard tab that is still open.
export const SPEECH_DEFAULTS: Readonly<SpeechOrder> = { listen: ["local"], speak: ["local"] };
/** A model or voice setting with this value let the provider's list decide. */
export const AUTO = "auto";
export const customOpen = (_c: Pick<Config, "speech">): boolean => false;
export const choiceOf = (c: Config, role: SpeechRole): SpeechChoice => ({ primary: "local", models: {}, voices: role === "speak" ? { local: voiceSettings(c).voice } : {} });

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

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

/** The spoken language: voice.lang's primary tag, else the owner's language. */
export function speakLang(c: Config): string {
  const tag = voiceSettings(c).lang?.trim().toLowerCase().split(/[-_]/)[0] ?? "";
  const owner = managersSettings(c).settings.ownerLanguage;
  return /^[a-z]{2,3}$/.test(tag) ? tag : otherLanguage(owner) ?? pickLang(owner, "");
}

/** Settings table rows for `config list|get|set`. */
export const SPEECH_SETTINGS: readonly Setting[] = [
  { key: "speech.livePreview", type: "bool", default: true, summary: "Show the words you say in the chat box while you speak, written by this computer; the final text comes when you stop", applies: "now", get: livePreview },
  { key: "speech.bargeIn", type: "bool", default: true, summary: "Interrupt by talking: in conversation mode the mic stays open while a reply is spoken, talking over it pauses it, your own words then stop it, and other sounds let it go on", applies: "now", get: bargeIn },
  { key: "speech.endOnLeave", type: "bool", default: false, summary: "End conversation when I leave the tab: switching to another tab or window ends a conversation instead of letting it keep talking and listening", applies: "now", get: endOnLeave },
  { key: "speech.cues.set", type: "text", values: CUE_SET_VALUES, default: "robot", summary: "Sound cues of conversation mode: robot bleeps, soft tones, or off", applies: "now", get: cueSet },
  ...CUE_NAMES.map((name): Setting => ({
    key: `speech.cues.${name}`, type: "text", values: CUE_OVERRIDE_VALUES, default: "default", applies: "now",
    summary: `Sound cue for ${CUE_WHAT[name]} (default = speech.cues.set)`, get: (c) => cueValue(c, name, CUE_OVERRIDE_VALUES, "default"),
  })),
];
