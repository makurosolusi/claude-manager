import { isLiveProvider, type LiveWriterId } from "../../speech/speech.line.ts";
import { getJson } from "@/lib/api.client.ts";
import { createLive, langTag, type Live } from "@/lib/live.transcript.ts";
import { CONFIG_PATH, type ConfigView } from "@/lib/settings.client.ts";
import { getSpeech } from "@/lib/speech.client.ts";

// The live preview's settings (speech.livePreview, speech.live, ownerLanguage), read from GET /api/config and kept a short while.
// When this computer is chosen, GET /api/speech says whether it can write now.

const TTL_MS = 10_000;
interface LiveOptions {
  on: boolean;
  lang: string;
  /** speech.live as it works now: who writes the words through our host, null = the browser. */
  relayed: LiveWriterId | null;
  /** This computer was chosen for listening (or the settings are unread): the browser's recogniser is never used, it may send the sound away. */
  here?: "ready" | "waiting";
}

/** Stands where the browser's recogniser would: fails at once, so the preview goes on through our host. */
const NO_BROWSER: Live = { start: (_onText, onFail) => onFail?.("this computer could not write them"), stop: () => "" };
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
  const o: LiveOptions = { on: true, lang: langTag(null), relayed: null };
  let at = now;
  try {
    const rows = (await getJson<ConfigView>(CONFIG_PATH)).settings;
    const lang = rows.find((r) => r.key === "ownerLanguage")?.value;
    const chosen = rows.find((r) => r.key === "speech.live")?.value;
    o.on = rows.find((r) => r.key === "speech.livePreview")?.value !== false;
    o.lang = langTag(typeof lang === "string" ? lang : null);
    if (isLiveProvider(chosen)) o.relayed = chosen;
    else if (chosen === "local") {
      o.here = "waiting"; // stays when the view cannot be read: no preview is better than one that leaves this computer
      const live = (await getSpeech()).live; // the row says what is chosen, not whether this computer can
      o.here = live?.onlyHere;
      if (live?.source === "local" && o.here !== "waiting") o.relayed = "local";
    }
  } catch (err) {
    console.warn(`live transcript: settings could not be read, no live words until they can: ${err instanceof Error ? err.message : String(err)}`);
    o.here = "waiting"; // this computer may be the chosen one: the browser's recogniser is used only after the settings say so
    at = now - TTL_MS + 1000; // asked again in a second
  }
  cached = { at, ...o };
  return cached;
}

/** A live preview made from the saved settings; null when the owner turned it off, while this computer alone may write and cannot yet, or while the settings are unread. */
export async function liveFromSettings(now: number = Date.now()): Promise<Live | null> {
  const o = await options(now);
  if (!o.on || o.here === "waiting") return null;
  return o.here === "ready" ? NO_BROWSER : createLive({ lang: o.lang });
}
