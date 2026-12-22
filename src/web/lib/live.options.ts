import { getJson } from "@/lib/api.client.ts";
import { createLive, langTag, type Live } from "@/lib/live.transcript.ts";
import { CONFIG_PATH, type ConfigView } from "@/lib/settings.client.ts";

// The live preview's settings (speech.livePreview, speech.live, ownerLanguage), read from GET /api/config and kept a short while.

const TTL_MS = 10_000;
interface LiveOptions { on: boolean; lang: string; /** speech.live: the owner chose OpenAI's paid live transcription. */ openai: boolean }
let cached: ({ at: number } & LiveOptions) | null = null;

/** Forget the answer (a test starts, or the switch was just changed). */
export const resetLiveOptions = (): void => { cached = null; };

/** True when the owner chose OpenAI for the live words (and has them on). */
export async function openAiLiveWanted(now: number = Date.now()): Promise<boolean> {
  const o = await options(now);
  return o.on && o.openai;
}

async function options(now: number): Promise<LiveOptions> {
  if (cached && now - cached.at < TTL_MS) return cached;
  try {
    const rows = (await getJson<ConfigView>(CONFIG_PATH)).settings;
    const lang = rows.find((r) => r.key === "ownerLanguage")?.value;
    cached = { at: now, on: rows.find((r) => r.key === "speech.livePreview")?.value !== false, lang: langTag(typeof lang === "string" ? lang : null), openai: rows.find((r) => r.key === "speech.live")?.value === "openai" };
  } catch (err) {
    console.warn(`live transcript: settings could not be read, using the defaults: ${err instanceof Error ? err.message : String(err)}`);
    cached = { at: now - TTL_MS + 1000, on: true, lang: langTag(null), openai: false }; // asked again in a second
  }
  return cached;
}

/** A live preview made from the saved settings; null when the owner turned it off. */
export async function liveFromSettings(now: number = Date.now()): Promise<Live | null> {
  const o = await options(now);
  return o.on ? createLive({ lang: o.lang }) : null;
}
