import { SPEECH_PROVIDERS } from "./speech.catalog.ts";
import { fits } from "./speech.pick.ts";
import type { SpeechModel, SpeechPickRef, SpeechProviderId } from "./speech.types.ts";

// Plain reasons for the Automatic speaking pick, shown under the current voice. Pure: what the pick already is, explained.

export const WHY_MAX = 3;

const langName = (lang: string): string => {
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(lang) ?? lang;
  } catch {
    return lang; // a tag Intl rejects: show it as is
  }
};
const cost = (m: SpeechModel): number => (m.price && m.price.unit !== "mtoken-audio" ? m.price.usd : Infinity);

/** Up to WHY_MAX reasons the `pick` is the one for `lang`: language fit, price among the `ready` providers, one voice in many languages. */
export function pickWhy(models: readonly SpeechModel[], pick: SpeechPickRef | null, lang: string, ready: readonly SpeechProviderId[]): string[] {
  const m = pick && models.find((x) => x.provider === pick.id && x.id === pick.model);
  if (!pick || !m) return [];
  const why: string[] = [];
  const voice = m.voices.find((v) => v.id === pick.voice);
  if (voice?.lang === lang || m.languages?.includes(lang)) why.push(`speaks ${langName(lang)}`);
  if (m.provider === "local") why.push("free, on this computer");
  else if (m.provider === "server") why.push("your own speech server");
  else if (SPEECH_PROVIDERS[m.provider].free === true) why.push("free tier, no charge until its limit");
  else {
    const rivals = models.filter((x) => ready.includes(x.provider) && !x.id.endsWith(":free") && fits(x, "speak", lang));
    if (m.price && rivals.length > 1 && rivals.every((x) => cost(x) >= cost(m))) why.push("cheapest with your keys");
  }
  const person = voice?.name ?? voice?.label;
  if (voice && person) {
    const tags = new Set(m.voices.filter((v) => (v.name ?? v.label) === person && v.lang).map((v) => v.lang));
    if (tags.size > 1) why.push(`same voice in ${tags.size} languages`);
  }
  return why.slice(0, WHY_MAX);
}
