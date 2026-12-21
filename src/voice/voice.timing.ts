// How fast spoken replies were, per reply turn, kept in memory on the host (T-827). Settings › Voice shows it as
// "Response speed"; nothing is saved to disk. Times are epoch ms; null = not known for that turn.

/** Spoken reply turns kept. */
export const TIMING_KEEP = 20;

export interface TurnTiming {
  turn: string;
  managerId: string;
  /** The owner sent the message this turn answers (from the dashboard send), when known. */
  ownerAt: number | null;
  /** The manager's first text of the reply arrived (the spoken reply opened). */
  firstDeltaAt: number;
  /** The first chunk's audio was made. */
  firstClipReadyAt: number | null;
  /** The first clip went out to the tabs. */
  firstClipSentAt: number | null;
  /** Chunks queued for speech in this turn. */
  chunks: number;
  /** Speech synthesis time of each chunk in order; null when it failed or was dropped. */
  ttsMs: (number | null)[];
}

export interface Timings {
  add(t: TurnTiming): void;
  /** Oldest first, at most TIMING_KEEP. */
  list(): TurnTiming[];
}

export function createTimings(keep = TIMING_KEEP): Timings {
  let turns: TurnTiming[] = [];
  return {
    add: (t) => void (turns = [...turns, t].slice(-keep)),
    list: () => turns.map((t) => ({ ...t, ttsMs: [...t.ttsMs] })),
  };
}
