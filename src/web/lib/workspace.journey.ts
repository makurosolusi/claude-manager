// What the journey card says, in plain words: step labels, time left, the bar and which request shows first. Pure; the host sends the data.
import type { Journey, JourneyEta, JourneyStepState } from "../../board/journey.types.ts";
import { dismissedMark } from "./dismissed.ts";
import { fmtInt, fmtRelative } from "./format.ts";
import type { ToneKey } from "./color.tokens.ts";
import { taskWhy } from "./host.words.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    step: { done: "Done", now: "In progress", checking: "Being checked", next: "Up next", waiting: "Waiting on you", stuck: "Stuck" },
    journey: { working: "Working", waiting: "Waiting on you", done: "Done", stuck: "Stuck", paused: "Paused", next: "Up next" },
    minutes: (m: number) => `${m} min`, hours: (h: number) => `${h} h`, hoursMinutes: (h: number, m: number) => `${h} h ${m} min`,
    range: (lo: number, hi: number) => `${lo}–${hi} min`, left: (range: string, atLeast: boolean) => `${atLeast ? "At least" : "About"} ${range} left`,
    allDone: (total: number) => `All ${total} ${total === 1 ? "step" : "steps"} done`, notStarted: "Not started", progress: (done: number, total: number) => `${done} of ${total} done`,
    paused: "Paused until you answer", stepOf: (n: number, total: number) => `step ${n} of ${total}`,
  },
  {
    step: { done: "Selesai", now: "Sedang berjalan", checking: "Sedang diperiksa", next: "Berikutnya", waiting: "Menunggu Anda", stuck: "Macet" },
    journey: { working: "Bekerja", waiting: "Menunggu Anda", done: "Selesai", stuck: "Macet", paused: "Dijeda", next: "Berikutnya" },
    minutes: (m) => `${fmtInt(m)} mnt`, hours: (h) => `${fmtInt(h)} jam`, hoursMinutes: (h, m) => `${fmtInt(h)} jam ${fmtInt(m)} mnt`,
    range: (lo, hi) => `${fmtInt(lo)}–${fmtInt(hi)} mnt`, left: (range, atLeast) => `${atLeast ? "Paling tidak" : "Sekitar"} ${range} lagi`,
    allDone: (total) => `Semua ${fmtInt(total)} langkah selesai`, notStarted: "Belum dimulai", progress: (done, total) => `${fmtInt(done)} dari ${fmtInt(total)} selesai`,
    paused: "Dijeda sampai Anda menjawab", stepOf: (n, total) => `langkah ${fmtInt(n)} dari ${fmtInt(total)}`,
  },
);

/**
 * The second line of a request's row. `percent` counts finished steps only and always stands beside "step n of m"; a request that is
 * its own only step (or has none yet) has no share to show (null), only what happens now.
 */
export function progressOf(j: Journey): { percent: number | null; text: string } {
  const own = j.total === 0 || (j.total === 1 && j.steps[0]?.title === j.title);
  if (own) {
    const step = j.steps[0];
    const now = j.waiting[0] ?? (step?.why ? taskWhy(step.why) : undefined) ?? j.work?.detail ?? step?.who;
    return { percent: null, text: now ?? (j.total === 0 ? SAY().notStarted : journeyWord(j.state)) };
  }
  const percent = Math.round((j.done / j.total) * 100);
  const current = j.steps.find((s) => s.state === "now") ?? j.steps.find((s) => s.state === "checking");
  return { percent, text: `${percent}% · ${SAY().stepOf(Math.min(j.done + 1, j.total), j.total)} · ${current?.title ?? journeyWord(j.state)}` };
}

export const stepWord = (state: JourneyStepState): string => SAY().step[state];
export const journeyWord = (state: Journey["state"]): string => SAY().journey[state];

/** Tone of a whole request's status dot. */
export const JOURNEY_TONE: Record<Journey["state"], ToneKey> = { working: "info", waiting: "warning", done: "success", stuck: "danger", paused: "neutral", next: "neutral" };

/** "45 min", "1 h", "1 h 15 min". */
export function minutesText(min: number): string {
  const m = Math.max(1, Math.round(min));
  if (m < 60) return SAY().minutes(m);
  return m % 60 === 0 ? SAY().hours(m / 60) : SAY().hoursMinutes(Math.floor(m / 60), m % 60);
}

/** "About 10–25 min left", "At least 10–25 min left" (some step has too few measured runs); null when no time was measured. */
export function etaText(eta: JourneyEta | null): string | null {
  if (!eta) return null;
  const lo = Math.max(1, Math.round(eta.minMin));
  const hi = Math.max(1, Math.round(eta.maxMin));
  const range = lo === hi ? minutesText(lo) : hi < 60 ? SAY().range(lo, hi) : `${minutesText(lo)}–${minutesText(hi)}`;
  return SAY().left(range, eta.partial);
}

/** The one step count the card shows: "2 of 5 done" while it runs, "Not started" before it has steps, "All 5 steps done" once finished. */
export const stepsText = (j: Pick<Journey, "done" | "total" | "state">): string =>
  j.state === "done" ? SAY().allDone(j.total) : j.total === 0 ? SAY().notStarted : SAY().progress(j.done, j.total);

/** Live work only: not finished, or still waiting on the owner. Also guards against an older host that still sends finished requests. */
export const isLiveJourney = (j: Journey): boolean => j.waiting.length > 0 || (j.state !== "done" && !(j.total > 0 && j.done >= j.total));

/** Whether he minimised the card to one line: one choice for every chat in this browser, open until he says otherwise. */
const foldedCard = dismissedMark("browser", "cm-journey-folded");
export const readFolded = (): boolean => foldedCard.get() === "1";
export const saveFolded = (folded: boolean): void => void foldedCard.set(folded ? "1" : "0");

/** The newest request he dismissed the card for, per chat. */
const dismissedCard = (chatId: string) => dismissedMark("browser", `cm-journey-dismissed:${chatId}`);

/** The newest request id the card was dismissed at in this chat (0 = never). */
export function readDismissed(chatId: string): number {
  const v = Number(dismissedCard(chatId).get());
  return Number.isFinite(v) && v > 0 ? v : 0;
}
export const saveDismissed = (chatId: string, requestId: number): void => void dismissedCard(chatId).set(String(requestId));

/** Dismissed until a request newer than the one it was dismissed at starts in the chat. */
export const isDismissed = (journeys: readonly Journey[], dismissedAt: number): boolean =>
  dismissedAt > 0 && journeys.every((j) => j.requestId <= dismissedAt);

/** The time line under the head: paused while waiting on the owner, the measured time left while it runs, else nothing. */
export function timeText(j: Pick<Journey, "state" | "eta" | "waiting">): string | null {
  if (j.state === "done") return null;
  // While the request waits on the owner the time left means nothing.
  if (j.state === "waiting" || j.waiting.length > 0) return SAY().paused;
  return etaText(j.eta);
}

/** Live requests only: the one that needs the owner first, then stuck, then the newest. */
export function orderJourneys(journeys: readonly Journey[] | undefined): Journey[] {
  const rank = (j: Journey) => (j.state === "waiting" || j.waiting.length ? 0 : j.state === "stuck" ? 1 : 2);
  return (journeys ?? []).filter(isLiveJourney).sort((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt);
}

/** "5m ago" for a millisecond epoch. */
export const agoText = (at: number, now: number): string => fmtRelative(new Date(at).toISOString(), now);
