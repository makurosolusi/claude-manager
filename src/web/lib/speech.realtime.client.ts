import type { LiveProviderId } from "../../speech/speech.line.ts";
import { estimateReadUsd } from "../../speech/speech.openai.ts";
import { median, TRIAL_SENTENCES, type TrialLine, type TrialRead, type TrialSpoken } from "../../speech/speech.reader.trial.ts";
import { errorOf, postJson, TRY_SAY } from "@/lib/speech.models.client.ts";

// Client of the realtime voice's trial (src/server/speech.realtime.api.ts) and its plain words.

export { READ_MAX_CHARS, TRIAL_SENTENCES, type TrialRead } from "../../speech/speech.reader.trial.ts";
export { REALTIME_VOICES, realtimeModel, realtimeVoice, type RealtimeVoice } from "../../speech/speech.openai.ts";
const ONE_API = "/api/speech/try/realtime";
const CHECK_API = "/api/speech/try/realtime/check";

/** One sentence read aloud, with an object URL of its sound (revoke it when done). */
export async function readAloud(voice: string, text: string, provider?: LiveProviderId): Promise<(TrialRead & { url: string }) | { error: string }> {
  const res = await postJson(ONE_API, { voice, text, provider });
  if (!res) return { error: TRY_SAY.network };
  if (!res.ok) return errorOf(res);
  const { audio, ...read } = (await res.json()) as TrialSpoken;
  return { ...read, url: URL.createObjectURL(new Blob([Uint8Array.from(atob(audio), (c) => c.charCodeAt(0))], { type: "audio/wav" })) };
}

export const CHECK_CUT = "The check stopped before the end. Try again.";
/** Runs the check, telling each result as it comes; resolves with why it ended early, null when all were read or `signal` stopped it. */
export async function runCheck(voice: string, onRead: (r: TrialRead) => void, signal: AbortSignal, provider?: LiveProviderId): Promise<string | null> {
  const res = await postJson(CHECK_API, { voice, provider }, signal);
  if (signal.aborted) return null;
  if (!res) return TRY_SAY.network;
  if (!res.ok || !res.body) return (await errorOf(res)).error;
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let rest = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return CHECK_CUT; // no `end` line: the dashboard went away
      const lines = (rest + value).split("\n");
      rest = lines.pop()!;
      for (const line of lines) {
        const l = JSON.parse(line) as TrialLine;
        if (l.type === "end") return l.why;
        onRead(l.read);
      }
    }
  } catch {
    return signal.aborted ? null : CHECK_CUT; // stopped by the owner, or the line to the dashboard dropped
  }
}

/** "≈ $0.0012", "≈ $0.03"; "$0" when nothing was paid. */
export const usdWords = (usd: number): string => (usd > 0 ? `≈ $${Math.max(usd, 0.0001).toFixed(usd < 0.01 ? 4 : 2)}` : "$0");
export const readPrice = (text: string, model?: string): string => `${usdWords(estimateReadUsd(text.length, undefined, model))} for this sentence · ${usdWords(estimateReadUsd(0, 60, model))} a minute of speech`;
export const checkAllPrice = (model?: string): string => `${usdWords(TRIAL_SENTENCES.reduce((n, s) => n + estimateReadUsd(s.text.length, undefined, model), 0))} for all ${TRIAL_SENTENCES.length}`;

export interface CheckSum { read: number; same: number; missed: TrialRead[]; medianMs: number | null; usd: number }
/** What the check found so far. A sentence that was not read in time has no reading time. */
export function sumCheck(reads: readonly TrialRead[]): CheckSum {
  const missed = reads.filter((r) => !r.same);
  return { read: reads.length, same: reads.length - missed.length, missed, medianMs: median(reads.filter((r) => r.fault !== "slow").map((r) => r.ms)), usd: reads.reduce((n, r) => n + r.usd, 0) };
}

/** What was wrong with a sentence, for the owner. */
export const FAULT_WORDS: Readonly<Record<NonNullable<TrialRead["fault"]>, string>> = {
  words: "Different words", long: "Too much sound for the text", silent: "No sound", cut: "Cut short", slow: "Not read in time",
};
