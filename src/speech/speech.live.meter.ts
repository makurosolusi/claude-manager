import type { UsageRow } from "./speech.types.ts";

// The seconds of live voice sessions, counted on the host from the audio it passes on. The rows go in the usage ledger under their
// own role ("live"), so they never count as a listening call.

/** The audio of a live session: 16-bit mono PCM at 24 kHz. */
export const LIVE_RATE = 24_000;
export const LIVE_BYTES_PER_S = LIVE_RATE * 2;

export interface LiveMeter {
  /** Counts `bytes` about to be passed on. */
  add(bytes: number): void;
  /** Writes what was counted since the last write; throws when the ledger can't be written (the amount is kept for the next try). */
  flush(): Promise<void>;
}

/** The meter of one session. */
export function createLiveMeter(o: { model: string; write: (row: UsageRow) => Promise<void>; now: () => number }): LiveMeter {
  let total = 0;
  let written = 0;
  let writing: Promise<void> = Promise.resolve();
  const write = async () => {
    const bytes = total - written;
    if (bytes <= 0) return;
    await o.write({ at: new Date(o.now()).toISOString(), id: "local", role: "live", ok: true, seconds: bytes / LIVE_BYTES_PER_S, usd: 0, model: o.model });
    written += bytes;
  };
  return {
    add: (bytes) => { total += bytes; },
    flush: () => (writing = writing.catch(() => undefined).then(write)), // one at a time; a failed write was reported to its own caller
  };
}
