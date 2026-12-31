import type { Consequence } from "../desktop/desktop.types.ts";

// The second look: before a press nobody can name, the fast model says from the picture alone what it leads to (docs/plans/ask-by-consequence-t2674.md).
// It never hears what the agent said.

/** image, size, px and crop as in `Probe.view`. app: the program's name. */
export interface PressQuestion {
  app: string;
  image: string;
  size: [number, number];
  px?: [number, number];
  crop?: string;
  /** key: as the agent wrote it, "enter" or "cmd+shift+k". type: letters that no text field takes, so each may be a command. */
  press: { do: "click" } | { do: "key"; key: string } | { do: "type"; text: string };
}

export interface SecondLook {
  /** Has a child ready before the first question. Called at the start of each list; costs nothing when one is ready. */
  warm(): void;
  /** What it leads to; null when no answer came in time or `signal` ended it: the caller then asks the owner. Never throws. */
  ask(q: PressQuestion, signal?: AbortSignal): Promise<Consequence | null>;
  /** Nobody works any more: ends the child. */
  rest(): Promise<void>;
}

/** Starts nothing until `warm` or `ask`. */
export const secondLook = (_log: (line: string) => void): SecondLook => ({ warm() {}, ask: async () => null, rest: async () => {} });
