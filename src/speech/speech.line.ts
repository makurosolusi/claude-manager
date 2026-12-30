// The words for a live session's socket to this computer's engine that failed (speech.live.ts). Nothing here repeats what the engine
// or the socket said.

/** Who wrote the words, as a page may be told: this computer, or a service of a host from before only this computer did. */
export type LiveWriterId = "local" | "openai" | "server";

const GONE = "the speech engine of this computer could not be reached";
export const LINE_WORDS = {
  /** Who is at the other end, inside a sentence. */
  who: "this computer",
  /** The socket could not be opened, or closed again before the session began. */
  notOpened: GONE,
  /** The session did not begin in time. */
  notReady: "this computer did not answer in time",
  /** An error event with this code. */
  error: (code: string): string => (code === "too_slow" ? "this computer is too busy to keep up" : "this computer could not write the words down"),
} as const;
