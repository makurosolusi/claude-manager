import { getJson } from "@/lib/api.client.ts";
import { createLive, langTag, type Live } from "@/lib/live.transcript.ts";
import { CONFIG_PATH, type ConfigView } from "@/lib/settings.client.ts";

// The live preview's two settings (speech.livePreview, ownerLanguage), read from GET /api/config and kept a short while.

const TTL_MS = 10_000;
let cached: { at: number; on: boolean; lang: string } | null = null;

/** Forget the answer (a test starts, or the switch was just changed). */
export const resetLiveOptions = (): void => { cached = null; };

async function options(now: number): Promise<{ on: boolean; lang: string }> {
  if (cached && now - cached.at < TTL_MS) return cached;
  try {
    const rows = (await getJson<ConfigView>(CONFIG_PATH)).settings;
    const lang = rows.find((r) => r.key === "ownerLanguage")?.value;
    cached = { at: now, on: rows.find((r) => r.key === "speech.livePreview")?.value !== false, lang: langTag(typeof lang === "string" ? lang : null) };
  } catch (err) {
    console.warn(`live transcript: settings could not be read, using the defaults: ${err instanceof Error ? err.message : String(err)}`);
    cached = { at: now - TTL_MS + 1000, on: true, lang: langTag(null) }; // asked again in a second
  }
  return cached;
}

/** A live preview made from the saved settings; null when the owner turned it off. */
export async function liveFromSettings(now: number = Date.now()): Promise<Live | null> {
  const o = await options(now);
  return o.on ? createLive({ lang: o.lang }) : null;
}
