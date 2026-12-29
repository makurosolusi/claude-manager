import type { Config } from "../config/config.store.ts";
import type { Setting } from "../control/config.settings.ts";
import { choseHere, localHere } from "./local/local.here.ts";
import { type LocalFiles, localFiles } from "./local/local.ready.ts";
import { ownLang } from "./speech.own.lang.ts";

// The two settings of live transcription: who writes the words while the owner speaks, and the monthly limit on what live
// sessions may cost. Both are owner-only: "openai" and "server" (Custom) send his voice out of this computer and may cost money, so
// nothing here turns them on by itself. "local" is this computer: free, and the default. While this computer is the owner's
// first choice for listening, it writes the live words too, whatever is saved: his speech goes nowhere else.

export const LIVE_SOURCES = ["local", "browser", "openai", "server"] as const;
export type LiveSource = (typeof LIVE_SOURCES)[number];
export const LIVE_SOURCE_DEFAULT: LiveSource = "local";
export const LIVE_CAP_DEFAULT_USD = 10;
export const LIVE_CAP_RANGE = [0, 1000] as const;

/** "local" while this computer is chosen for listening; else speech.live as saved, or the default. The saved value stays. */
export const liveChosen = (c: Config): LiveSource =>
  choseHere(c, "listen") ? "local" : LIVE_SOURCES.find((s) => s === (c.speech as Record<string, unknown> | undefined)?.live) ?? LIVE_SOURCE_DEFAULT;

const hereNow = (c: Config, files: LocalFiles): boolean => localHere() && files.here("listen", ownLang(c));

/**
 * "This computer" chosen for listening: the browser's recogniser, which may send the sound away, is never used. "waiting" = no
 * live words until this computer can write them. Undefined = not chosen.
 */
export const onlyHere = (c: Config, files: LocalFiles = localFiles): "ready" | "waiting" | undefined =>
  choseHere(c, "listen") ? (hereNow(c, files) ? "ready" : "waiting") : undefined;

/**
 * Who really writes (the files are only looked for, never fetched). A saved choice counts as it is; unset is this computer only
 * where it is asked first for listening (`first`). The browser stands in while this computer can't, unless `onlyHere`.
 */
export function liveSource(c: Config, files: LocalFiles = localFiles, first = true): LiveSource {
  const saved = (c.speech as Record<string, unknown> | undefined)?.live;
  const chosen = liveChosen(c);
  if (chosen !== "local" || onlyHere(c, files)) return chosen;
  return (saved === chosen || first) && hereNow(c, files) ? chosen : "browser";
}

/** speech.monthlyCapUsd: anything but a number in range reads as the default. */
export function liveCapUsd(c: Config): number {
  const v = (c.speech as Record<string, unknown> | undefined)?.monthlyCapUsd;
  return typeof v === "number" && v >= LIVE_CAP_RANGE[0] && v <= LIVE_CAP_RANGE[1] ? v : LIVE_CAP_DEFAULT_USD;
}

const OWNER = "the dashboard's Settings › Voice";
export const LIVE_SETTINGS: readonly Setting[] = [
  {
    key: "speech.live", type: "text", values: LIVE_SOURCES, default: LIVE_SOURCE_DEFAULT, applies: "now", ownerOnly: OWNER, get: liveChosen,
    summary: "Who writes your words while you speak: local (free, this computer; the browser does it while this computer can't), browser (free, the browser's own speech recognition), openai (paid, OpenAI's live transcription with your OpenAI key) or server (the live model your Custom server lists, at voice.baseUrl); all but browser need speech.livePreview on. While this computer is your first choice for listening it reads local and only this computer writes; what you saved counts again once another service listens",
  },
  {
    key: "speech.monthlyCapUsd", type: "number", range: LIVE_CAP_RANGE, default: LIVE_CAP_DEFAULT_USD, applies: "now", ownerOnly: OWNER, get: liveCapUsd,
    summary: "Most that paid live voice sessions may cost in a calendar month, in USD (0 = none), Custom's counted at OpenAI's price; at the limit they stop and talking goes on the usual way. The text of a recording waits once live sessions and recordings together reach it",
  },
];
