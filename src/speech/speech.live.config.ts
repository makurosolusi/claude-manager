import type { Config } from "../config/config.store.ts";
import type { Setting } from "../control/config.settings.ts";

// The two settings of live transcription: who writes the words while the owner speaks, and the monthly limit on what live
// sessions may cost. Both are owner-only: "openai" sends his voice to a paid service, so nothing here turns it on by itself.

export const LIVE_SOURCES = ["browser", "openai"] as const;
export type LiveSource = (typeof LIVE_SOURCES)[number];
export const LIVE_SOURCE_DEFAULT: LiveSource = "browser";
export const LIVE_CAP_DEFAULT_USD = 10;
export const LIVE_CAP_RANGE = [0, 1000] as const;

/** speech.live: only an explicit "openai" is the paid one. */
export const liveSource = (c: Config): LiveSource => ((c.speech as Record<string, unknown> | undefined)?.live === "openai" ? "openai" : LIVE_SOURCE_DEFAULT);

/** speech.monthlyCapUsd: anything but a number in range reads as the default. */
export function liveCapUsd(c: Config): number {
  const v = (c.speech as Record<string, unknown> | undefined)?.monthlyCapUsd;
  return typeof v === "number" && v >= LIVE_CAP_RANGE[0] && v <= LIVE_CAP_RANGE[1] ? v : LIVE_CAP_DEFAULT_USD;
}

const OWNER = "the dashboard's Settings › Voice";
export const LIVE_SETTINGS: readonly Setting[] = [
  {
    key: "speech.live", type: "text", values: LIVE_SOURCES, default: LIVE_SOURCE_DEFAULT, applies: "now", ownerOnly: OWNER, get: liveSource,
    summary: "Who writes your words while you speak: browser (free, the browser's own speech recognition) or openai (paid, OpenAI's live transcription with your OpenAI key; needs speech.livePreview on)",
  },
  {
    key: "speech.monthlyCapUsd", type: "number", range: LIVE_CAP_RANGE, default: LIVE_CAP_DEFAULT_USD, applies: "now", ownerOnly: OWNER, get: liveCapUsd,
    summary: "Most that paid live voice sessions may cost in a calendar month, in USD (0 = none); at the limit they stop and talking goes on the usual way. The text of a recording waits once live sessions and recordings together reach it",
  },
];
