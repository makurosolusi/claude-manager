import type { Config } from "../config/config.store.ts";
import type { Setting } from "../control/config.settings.ts";
import { canDo, isProviderId, SPEECH_PROVIDER_IDS } from "./speech.catalog.ts";
import type { SpeechProviderId, SpeechRole } from "./speech.types.ts";

// Speech provider order (config.json `speech`): two ordered lists. The order is the priority; an id missing from a list
// means that role is off for it. Read fresh on every load; nothing is written back.

export interface SpeechSettings {
  listen: SpeechProviderId[];
  speak: SpeechProviderId[];
}

export const SPEECH_DEFAULTS: Readonly<SpeechSettings> = { listen: ["groq", "openrouter"], speak: ["server", "openrouter"] };

/** The ids of `raw` that can do `role`, first occurrence only; an empty or broken list reads as the default. */
function orderOf(raw: unknown, role: SpeechRole): SpeechProviderId[] {
  const ids = Array.isArray(raw) ? [...new Set(raw.filter(isProviderId).filter((id) => canDo(id, role)))] : [];
  return ids.length ? ids : [...SPEECH_DEFAULTS[role]];
}

export const speechSettings = (c: Config): SpeechSettings => ({ listen: orderOf(c.speech?.listen, "listen"), speak: orderOf(c.speech?.speak, "speak") });

const OWNER = "the dashboard's Settings › Speech providers";

/** Settings table rows for `config list|get|set`. Owner-only: the order decides where the owner's audio and keys go. */
export const SPEECH_SETTINGS: readonly Setting[] = [
  { key: "speech.listen", type: "list", values: SPEECH_PROVIDER_IDS, default: SPEECH_DEFAULTS.listen, summary: "Providers that turn your voice into text, first tried first (groq, openrouter)", applies: "now", ownerOnly: OWNER, get: (c) => speechSettings(c).listen },
  { key: "speech.speak", type: "list", values: SPEECH_PROVIDER_IDS, default: SPEECH_DEFAULTS.speak, summary: "Providers that speak updates, first tried first (server, openrouter)", applies: "now", ownerOnly: OWNER, get: (c) => speechSettings(c).speak },
];
