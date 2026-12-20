// What the journey card says, in plain words: step labels, time left, the bar and which request shows first. Pure; the host sends the data.
import type { Journey, JourneyEta, JourneyStepState } from "../../board/journey.types.ts";
import { fmtRelative } from "./format.ts";
import type { ToneKey } from "./color.tokens.ts";

export const STEP_WORD: Record<JourneyStepState, string> = {
  done: "Done", now: "In progress", checking: "Being checked", next: "Up next", waiting: "Waiting on you", stuck: "Stuck",
};

/** Tone of a whole request's status dot. */
export const JOURNEY_TONE: Record<Journey["state"], ToneKey> = { working: "info", waiting: "warning", done: "success", stuck: "danger" };
export const JOURNEY_WORD: Record<Journey["state"], string> = { working: "Working on it", waiting: "Waiting on you", done: "Done", stuck: "Stuck" };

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

/** The bar's fill in whole percent, 0 to 100. */
export const progressPct = (done: number, total: number): number => (total > 0 ? Math.min(100, Math.max(0, Math.round((done / total) * 100))) : 0);

/** "Step 3 of 5" while it runs (the step being worked on), "All 5 steps done" once finished. */
export const stepsText = (j: Pick<Journey, "done" | "total" | "state">): string =>
  j.state === "done" ? `All ${j.total} ${j.total === 1 ? "step" : "steps"} done` : `${Math.min(j.done + 1, j.total)} of ${j.total} steps`;

/** Open requests first (the one that needs the owner, then the newest), then the finished ones. */
export function orderJourneys(journeys: readonly Journey[] | undefined): Journey[] {
  const rank = (j: Journey) => (j.state === "waiting" ? 0 : j.state === "stuck" ? 1 : j.state === "working" ? 2 : 3);
  return [...(journeys ?? [])].sort((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt);
}

/** "5m ago" for a millisecond epoch. */
export const agoText = (at: number, now: number): string => fmtRelative(new Date(at).toISOString(), now);
