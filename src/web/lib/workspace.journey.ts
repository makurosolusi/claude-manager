// What the journey card says, in plain words: step labels, time left, the bar and which request shows first. Pure; the host sends the data.
import type { Journey, JourneyEta, JourneyStepState } from "../../board/journey.types.ts";
import { fmtRelative } from "./format.ts";
import type { ToneKey } from "./color.tokens.ts";

export const STEP_WORD: Record<JourneyStepState, string> = {
  done: "Done", now: "In progress", checking: "Being checked", next: "Up next", waiting: "Waiting on you", stuck: "Stuck",
};

/** Tone of a whole request's status dot. */
export const JOURNEY_TONE: Record<Journey["state"], ToneKey> = { working: "info", waiting: "warning", done: "success", stuck: "danger", paused: "neutral", next: "neutral" };
export const JOURNEY_WORD: Record<Journey["state"], string> = { working: "Working", waiting: "Waiting on you", done: "Done", stuck: "Stuck", paused: "Paused", next: "Up next" };

/** "45 min", "1 h", "1 h 15 min". */
export function minutesText(min: number): string {
  const m = Math.max(1, Math.round(min));
  if (m < 60) return `${m} min`;
  return m % 60 === 0 ? `${m / 60} h` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

/** "About 10–25 min left", "At least 10–25 min left" (some step has too few measured runs); null when no time was measured. */
export function etaText(eta: JourneyEta | null): string | null {
  if (!eta) return null;
  const lo = Math.max(1, Math.round(eta.minMin));
  const hi = Math.max(1, Math.round(eta.maxMin));
  const range = lo === hi ? minutesText(lo) : hi < 60 ? `${lo}–${hi} min` : `${minutesText(lo)}–${minutesText(hi)}`;
  return `${eta.partial ? "At least" : "About"} ${range} left`;
}

/** The one step count the card shows: "2 of 5 done" while it runs, "Not started" before it has steps, "All 5 steps done" once finished. */
export const stepsText = (j: Pick<Journey, "done" | "total" | "state">): string =>
  j.state === "done" ? `All ${j.total} ${j.total === 1 ? "step" : "steps"} done` : j.total === 0 ? "Not started" : `${j.done} of ${j.total} done`;

/** Live work only: not finished, or still waiting on the owner. Also guards against an older host that still sends finished requests. */
export const isLiveJourney = (j: Journey): boolean => j.waiting.length > 0 || (j.state !== "done" && !(j.total > 0 && j.done >= j.total));

/** localStorage key of the newest request the owner dismissed the card for, per chat. */
export const dismissKey = (chatId: string): string => `cm-journey-dismissed:${chatId}`;

/** The newest request id the card was dismissed at in this chat (0 = never). */
export function readDismissed(chatId: string, store?: Pick<Storage, "getItem">): number {
  try {
    const v = Number((store ?? localStorage).getItem(dismissKey(chatId)));
    return Number.isFinite(v) && v > 0 ? v : 0;
  } catch { /* storage blocked: the card shows */ }
  return 0;
}

export function saveDismissed(chatId: string, requestId: number, store?: Pick<Storage, "setItem">): void {
  try { (store ?? localStorage).setItem(dismissKey(chatId), String(requestId)); } catch { /* storage blocked: the card comes back on reload */ }
}

/** Dismissed until a request newer than the one it was dismissed at starts in the chat. */
export const isDismissed = (journeys: readonly Journey[], dismissedAt: number): boolean =>
  dismissedAt > 0 && journeys.every((j) => j.requestId <= dismissedAt);

/** While the request waits on the owner the time left means nothing: this replaces it. */
export const PAUSED_TEXT = "Paused until you answer";

/** The time line under the head: paused while waiting on the owner, the measured time left while it runs, else nothing. */
export function timeText(j: Pick<Journey, "state" | "eta" | "waiting">): string | null {
  if (j.state === "done") return null;
  if (j.state === "waiting" || j.waiting.length > 0) return PAUSED_TEXT;
  return etaText(j.eta);
}

/** Live requests only: the one that needs the owner first, then stuck, then the newest. */
export function orderJourneys(journeys: readonly Journey[] | undefined): Journey[] {
  const rank = (j: Journey) => (j.state === "waiting" || j.waiting.length ? 0 : j.state === "stuck" ? 1 : 2);
  return (journeys ?? []).filter(isLiveJourney).sort((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt);
}

/** "5m ago" for a millisecond epoch. */
export const agoText = (at: number, now: number): string => fmtRelative(new Date(at).toISOString(), now);
