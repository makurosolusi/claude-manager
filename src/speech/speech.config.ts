import type { Config } from "../config/config.store.ts";
import type { Setting } from "../control/config.settings.ts";
import { canDo, isProviderId, SPEECH_PROVIDER_IDS } from "./speech.catalog.ts";
import { cachedStats, type RoleStats, rankOrder } from "./speech.rank.ts";
import type { SpeechProviderId, SpeechRole } from "./speech.types.ts";

// Speech provider order (config.json `speech`). `auto` (absent = true) picks the order from the usage ledger
// (speech.rank.ts); otherwise the owner's two saved lists ("My order") are used: the order is the priority, and an id
// missing from a list means that role is off for it. Read fresh on every load; nothing is written back.

export type SpeechOrder = Record<SpeechRole, SpeechProviderId[]>;
export interface SpeechSettings extends SpeechOrder {
  auto: boolean;
}

export const SPEECH_DEFAULTS: Readonly<SpeechOrder> = { listen: ["groq", "openrouter"], speak: ["server", "openrouter"] };
export const SPEECH_AUTO_DEFAULT = true;

/** The ids of `raw` that can do `role`, first occurrence only; an empty or broken list reads as the default. */
function orderOf(raw: unknown, role: SpeechRole): SpeechProviderId[] {
  const ids = Array.isArray(raw) ? [...new Set(raw.filter(isProviderId).filter((id) => canDo(id, role)))] : [];
  return ids.length ? ids : [...SPEECH_DEFAULTS[role]];
}

/** speech.auto: anything but an explicit false is on. */
export const speechAuto = (c: Config): boolean => (typeof c.speech?.auto === "boolean" ? c.speech.auto : SPEECH_AUTO_DEFAULT);

/** The owner's saved lists ("My order"), whether or not they are in use. */
export const savedOrder = (c: Config): SpeechOrder => ({ listen: orderOf(c.speech?.listen, "listen"), speak: orderOf(c.speech?.speak, "speak") });

/** The lists in effect: the automatic order when speech.auto is on (from `stats`, default the per-process ledger cache), else the saved one. */
export function speechSettings(c: Config, stats?: (id: SpeechProviderId, role: SpeechRole) => RoleStats | undefined): SpeechSettings {
  if (!speechAuto(c)) return { ...savedOrder(c), auto: false };
  const of = stats ?? cachedStats();
  return { listen: rankOrder("listen", (id) => of(id, "listen")), speak: rankOrder("speak", (id) => of(id, "speak")), auto: true };
}

const OWNER = "the dashboard's Settings › Speech providers";

/** Settings table rows for `config list|get|set`. Owner-only: the order decides where the owner's audio and keys go. */
export const SPEECH_SETTINGS: readonly Setting[] = [
  { key: "speech.auto", type: "bool", default: SPEECH_AUTO_DEFAULT, summary: "Pick the provider order automatically (working, free and fast first); off = use speech.listen and speech.speak as saved", applies: "now", ownerOnly: OWNER, get: speechAuto },
  { key: "speech.listen", type: "list", values: SPEECH_PROVIDER_IDS, default: SPEECH_DEFAULTS.listen, summary: "Your order for turning voice into text, first tried first (groq, openrouter); used when speech.auto is off", applies: "now", ownerOnly: OWNER, get: (c) => savedOrder(c).listen },
  { key: "speech.speak", type: "list", values: SPEECH_PROVIDER_IDS, default: SPEECH_DEFAULTS.speak, summary: "Your order for speaking updates, first tried first (server, openrouter); used when speech.auto is off", applies: "now", ownerOnly: OWNER, get: (c) => savedOrder(c).speak },
];
