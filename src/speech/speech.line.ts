import type { SpeechProviderId } from "./speech.types.ts";

// The words for a socket to a realtime API that failed (speech.live.ts, speech.reader.ts): OpenAI's own, or the owner's server that
// passes connections on to it (Custom). A proxy often lists a model it can't connect live, and that must not read like a wrong key.
// Nothing here repeats what the other side or the socket said: that may hold an address or echo the request.

/** The providers a live session can run on. */
export type LiveProviderId = Extract<SpeechProviderId, "openai" | "server">;
/** Who can write the words of a live session: those, or this computer. */
export type LiveWriterId = LiveProviderId | "local";
export const isLiveProvider = (v: unknown): v is LiveProviderId => v === "openai" || v === "server";

/** Bun's message for an upgrade that got an ordinary HTTP answer (checked with Bun 1.4.5). */
const ANSWERED = /Expected 101 status code: (\d{3})/;
const REFUSED: readonly string[] = ["401", "403"];

const OPENAI_ERRORS: Readonly<Record<string, string>> = {
  invalid_api_key: "OpenAI refused the key",
  insufficient_quota: "the OpenAI account needs credit",
  rate_limit_exceeded: "OpenAI is at its limit right now",
  model_not_found: "OpenAI no longer offers this live model to your key",
};

export interface LineWords {
  /** Who is at the other end, inside a sentence. */
  who: string;
  /** The socket could not be opened; `message` is the socket's own error, read but never repeated. */
  notOpened(message: string): string;
  /** It opened and closed again before the session began. */
  closedEarly: string;
  /** The session did not begin in time; `heard`: something came over the line. */
  notReady(heard: boolean): string;
  /** An error event with this code. */
  error(code: string): string;
}
export function lineWords(provider: LiveWriterId, model: string): LineWords {
  if (provider === "local") {
    const gone = "the speech engine of this computer could not be reached";
    return {
      who: "this computer", closedEarly: gone, notOpened: () => gone, notReady: () => "this computer did not answer in time",
      error: (code) => (code === "too_slow" ? "this computer is too busy to keep up" : "this computer could not write the words down"),
    };
  }
  if (provider === "openai") {
    return {
      who: "OpenAI", closedEarly: "OpenAI did not accept the connection", notReady: () => "OpenAI did not answer in time",
      notOpened: () => "OpenAI could not be reached or refused the key", error: (code) => OPENAI_ERRORS[code] ?? "OpenAI answered with an error",
    };
  }
  const notPassed = `your server has ${model} but doesn't pass live connections`;
  const errors: Readonly<Record<string, string>> = {
    invalid_api_key: "your server's own OpenAI key was refused", insufficient_quota: "the OpenAI account behind your server needs credit",
    rate_limit_exceeded: "your server is at its limit right now", model_not_found: `your server lists ${model} but can't use it`,
  };
  return {
    who: "your server", closedEarly: notPassed, notReady: (heard) => (heard ? "your server did not answer in time" : notPassed),
    notOpened(message) {
      const status = ANSWERED.exec(message)?.[1];
      return !status ? "your server could not be reached" : REFUSED.includes(status) ? "your server refused the key for live connections" : notPassed;
    },
    error: (code) => errors[code] ?? "your server answered with an error",
  };
}
