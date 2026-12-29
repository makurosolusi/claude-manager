import type { LiveWriterId } from "../../speech/speech.line.ts";
import { getJson } from "@/lib/api.client.ts";
import type { Live } from "@/lib/live.transcript.ts";
import { CONFIG_PATH, type ConfigView } from "@/lib/settings.client.ts";
import { forgetSpeech, sharedSpeech } from "@/lib/speech.client.ts";

// The live words' switch (speech.livePreview, from GET /api/config) and whether this computer can write them now (GET /api/speech), kept a
// short while. Only this computer writes them: the browser's own recogniser may send the sound away, so it is never made.

const TTL_MS = 10_000;
interface LiveOptions { on: boolean; ready: boolean }

/** Stands where a recogniser of the browser would: fails at once, so the preview goes on through our host. */
const NO_BROWSER: Live = { start: (_onText, onFail) => onFail?.("this computer could not write them"), stop: () => "" };
let cached: ({ at: number } & LiveOptions) | null = null;

/** Forget the answer (a test starts, or the switch was just changed). */
export const resetLiveOptions = (): void => { cached = null; forgetSpeech(); };

async function options(now: number): Promise<LiveOptions> {
  if (cached && now - cached.at < TTL_MS) return cached;
  const o: LiveOptions = { on: true, ready: false };
  let at = now;
  try {
    const rows = (await getJson<ConfigView>(CONFIG_PATH)).settings;
    o.on = rows.find((r) => r.key === "speech.livePreview")?.value !== false;
    if (o.on) o.ready = (await sharedSpeech(now)).live?.onlyHere === "ready";
  } catch (err) {
    console.warn(`live transcript: settings could not be read, no live words until they can: ${err instanceof Error ? err.message : String(err)}`);
    at = now - TTL_MS + 1000; // asked again in a second
  }
  cached = { at, ...o };
  return cached;
}

/** Who writes the live words: this computer, or null while they are off or it can't yet. */
export async function relayedLive(now: number = Date.now()): Promise<LiveWriterId | null> {
  const o = await options(now);
  return o.on && o.ready ? "local" : null;
}

/** A live preview made from the saved settings; null when the owner turned it off, this computer can't write yet, or the settings are unread. */
export const liveFromSettings = async (now: number = Date.now()): Promise<Live | null> => ((await relayedLive(now)) ? NO_BROWSER : null);
