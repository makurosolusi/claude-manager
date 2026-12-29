// Live words while the owner speaks: the shape one source of them has, and what the box takes when the clip is done. They are only a
// preview: the server transcript (mic.record) stays the final text.

export interface Live {
  /** Starts listening; `onText` gets all the words so far, and whether they are final; `onFail` once, with the reason, when it can't. Never throws. */
  start(onText: (text: string, isFinal: boolean) => void, onFail?: (reason: string) => void): void;
  /** Stops; returns the words heard. Never throws. */
  stop(): string;
}

/** What the box takes when a clip is done: the server's text; if that failed or is empty, the live words; null when there is nothing. */
export function finalWords(server: { text: string } | { error: string }, live: string): string | null {
  const t = "text" in server ? server.text.trim() : "";
  return t || live.trim() || null;
}
