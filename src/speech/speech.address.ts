import { type Config, loadConfigSync } from "../config/config.store.ts";
import type { Setting } from "../control/config.settings.ts";
import { ADDRESS_PROBLEM_TEXT, addressRefusal, VOICE_DEFAULTS, voiceSettings } from "../voice/voice.config.ts";
import { LOCAL_BASE } from "./local/local.here.ts";
import { keyPrint } from "./speech.health.ts";
import type { ProviderAddress, SpeechProviderId } from "./speech.types.ts";

// Where each speech provider is called. The defaults live here only; the owner's own address (speech.baseUrls.<id>, for
// Custom voice.baseUrl) replaces one. A provider's key goes to this address and nowhere else, so a saved address that
// can't be used reads as "" (no call at all), never as the default.

export const SPEECH_BASE_DEFAULTS: Readonly<Record<SpeechProviderId, string>> = {
  local: LOCAL_BASE, // no place on the network: it can't be changed and is shown nowhere
  openai: "https://api.openai.com/v1",
  openrouter: "https://openrouter.ai/api/v1",
  server: VOICE_DEFAULTS.baseUrl,
};
const OVERRIDABLE = ["openai", "openrouter"] as const;
/** The config key that holds a provider's address. */
export const addressKey = (id: SpeechProviderId): string => (id === "server" ? "voice.baseUrl" : `speech.baseUrls.${id}`);
const normalize = (v: string): string => v.trim().replace(/\/+$/, "");

/** Why `value` can't be a provider's address (the rule of voice.baseUrl); null = usable. Never repeats the value: it may hold a login. */
export function baseUrlRefusal(value: string): string | null {
  if (!URL.canParse(normalize(value))) return "That is not a web address; use one like https://your-server/v1.";
  return addressRefusal(normalize(value))?.replace("voice.baseUrl", "The address") ?? null;
}

/** The address of `id` in use, its default, and why a saved one can't be used. */
export function providerAddress(id: SpeechProviderId, c: Config): ProviderAddress {
  const defaultUrl = SPEECH_BASE_DEFAULTS[id];
  if (id === "local") return { baseUrl: defaultUrl, defaultUrl, problem: null };
  if (id === "server") {
    const v = voiceSettings(c);
    return { baseUrl: v.baseUrl, defaultUrl, problem: v.addressProblem };
  }
  const all = c.speech?.baseUrls;
  const raw = all && typeof all === "object" ? (all as Record<string, unknown>)[id] : undefined;
  const saved = typeof raw === "string" ? normalize(raw) : "";
  if (!saved) return { baseUrl: defaultUrl, defaultUrl, problem: null };
  return baseUrlRefusal(saved) === null ? { baseUrl: saved, defaultUrl, problem: null } : { baseUrl: "", defaultUrl, problem: ADDRESS_PROBLEM_TEXT };
}

/** The address of `id` as saved right now: what a call uses when its caller gave none. */
export const savedBase = (id: SpeechProviderId): string => providerAddress(id, loadConfigSync()).baseUrl;

/** The addresses of `ids` in one config, so everything about one call uses the same one. */
export const basesOf = (ids: readonly SpeechProviderId[], c: Config): Partial<Record<SpeechProviderId, string>> => Object.fromEntries(ids.map((id) => [id, providerAddress(id, c).baseUrl]));

/**
 * What a provider's failures are held against: its key AND the address it was used at, so correcting either one is tried at
 * once. At the default address it is the key's own fingerprint, as usage rows from before addresses counted have it.
 */
export function accessPrint(id: SpeechProviderId, key: string, base: string): string {
  const at = normalize(base);
  return keyPrint(at === SPEECH_BASE_DEFAULTS[id] ? key : `${at}\n${key}`);
}

/** Settings table rows. Owner-only: the address receives the provider's key. */
export const ADDRESS_SETTINGS: readonly Setting[] = OVERRIDABLE.map((id) => ({
  key: addressKey(id), type: "text", default: SPEECH_BASE_DEFAULTS[id], applies: "now", ownerOnly: "the dashboard's Settings › Speech providers",
  summary: `Address of ${id === "openai" ? "OpenAI" : "OpenRouter"} (its key and your audio are sent there)`,
  check: async (v) => {
    const why = baseUrlRefusal(v);
    if (why) throw new Error(`${addressKey(id)}: ${why}`);
  },
  get: (c) => providerAddress(id, c).baseUrl,
}));
