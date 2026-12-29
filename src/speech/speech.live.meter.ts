import type { Config } from "../config/config.store.ts";
import type { LocalFiles } from "./local/local.ready.ts";
import { liveCapUsd, liveChosen, liveSource, onlyHere } from "./speech.live.config.ts";
import type { LiveUseView, SpeechProviderId, UsageRow } from "./speech.types.ts";
import { monthRows } from "./speech.usage.ts";

// What live voice sessions cost, counted on the host from the audio it sends on, and the monthly cap on it. The rows go in the
// usage ledger under their own role ("live"), so they count in the month's spend but never as a listening call.

/** The audio of a live session: 16-bit mono PCM at 24 kHz. */
export const LIVE_RATE = 24_000;
export const LIVE_BYTES_PER_S = LIVE_RATE * 2;
/** Sums of small prices are not exact; this much under the cap counts as reached. */
const EPSILON_USD = 1e-9;

export const capReached = (usedUsd: number, capUsd: number): boolean => usedUsd >= capUsd - EPSILON_USD;

/** Live sessions of the calendar month that holds `now`, against the owner's cap. */
export function liveUse(rows: readonly UsageRow[], c: Config, now: number, files?: LocalFiles, first?: boolean): LiveUseView {
  const mine = monthRows(rows, now).filter((r) => r.role === "live" && r.id !== "local"); // what this computer wrote cost nothing and was sent nowhere
  const usedUsd = mine.reduce((n, r) => n + (r.usd ?? 0), 0);
  const capUsd = liveCapUsd(c);
  const only = onlyHere(c, files);
  return { source: liveSource(c, files, first), ...(only ? { onlyHere: only } : {}), chosen: liveChosen(c), usedUsd, capUsd, reached: capReached(usedUsd, capUsd), seconds: mine.reduce((n, r) => n + (r.seconds ?? 0), 0) };
}

export interface LiveMeter {
  /** Counts `bytes` about to be sent; false (nothing counted) once the cap is reached. */
  add(bytes: number): boolean;
  /** Writes what was counted since the last write; throws when the ledger can't be written (the amount is kept for the next try). */
  flush(): Promise<void>;
}

/** The meter of one session: `usedUsd` is what the month had cost before it. */
export function createLiveMeter(o: { id: SpeechProviderId; model: string; usdPerHour: number; usedUsd: number; capUsd: number; write: (row: UsageRow) => Promise<void>; now: () => number }): LiveMeter {
  const usd = (bytes: number) => (bytes / LIVE_BYTES_PER_S / 3600) * o.usdPerHour;
  let total = 0;
  let written = 0;
  let writing: Promise<void> = Promise.resolve();
  const write = async () => {
    const bytes = total - written;
    if (bytes <= 0) return;
    await o.write({ at: new Date(o.now()).toISOString(), id: o.id, role: "live", ok: true, seconds: bytes / LIVE_BYTES_PER_S, usd: usd(bytes), model: o.model });
    written += bytes;
  };
  return {
    add(bytes) {
      if (capReached(o.usedUsd + usd(total), o.capUsd)) return false;
      total += bytes;
      return true;
    },
    flush: () => (writing = writing.catch(() => undefined).then(write)), // one at a time; a failed write was reported to its own caller
  };
}
