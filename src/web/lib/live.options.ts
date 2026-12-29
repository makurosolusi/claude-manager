import { isLiveProvider, type LiveWriterId } from "../../speech/speech.line.ts";
import { getJson } from "@/lib/api.client.ts";
import { createLive, langTag, type Live } from "@/lib/live.transcript.ts";
import { CONFIG_PATH, type ConfigView } from "@/lib/settings.client.ts";

// The live preview's settings (speech.livePreview, speech.live, ownerLanguage), read from GET /api/config and kept a short while.

const TTL_MS = 10_000;
interface LiveOptions { on: boolean; lang: string; /** speech.live as it works now: who writes the words through our host, null = the browser. */ relayed: LiveWriterId | null }
let cached: ({ at: number } & LiveOptions) | null = null;

/** Forget the answer (a test starts, or the switch was just changed). */
export const resetLiveOptions = (): void => { cached = null; };

/** Who writes the live words through our host: this computer, OpenAI or the owner's own server; null when the browser does or they are off. */
export async function relayedLive(now: number = Date.now()): Promise<LiveWriterId | null> {
  const o = await options(now);
  return o.on ? o.relayed : null;
}

async function options(now: number): Promise<LiveOptions> {
  if (cached && now - cached.at < TTL_MS) return cached;
  try {
    const rows = (await getJson<ConfigView>(CONFIG_PATH)).settings;
    const lang = rows.find((r) => r.key === "ownerLanguage")?.value;
    const source = rows.find((r) => r.key === "speech.live")?.value;
    cached = { at: now, on: rows.find((r) => r.key === "speech.livePreview")?.value !== false, lang: langTag(typeof lang === "string" ? lang : null), relayed: source === "local" || isLiveProvider(source) ? source : null };
  } catch (err) {
    console.warn(`live transcript: settings could not be read, using the defaults: ${err instanceof Error ? err.message : String(err)}`);
    cached = { at: now - TTL_MS + 1000, on: true, lang: langTag(null), relayed: null }; // asked again in a second
  }
  return cached;
}

/** A live preview made from the saved settings; null when the owner turned it off. */
export async function liveFromSettings(now: number = Date.now()): Promise<Live | null> {
  const o = await options(now);
  return o.on ? createLive({ lang: o.lang }) : null;
}
