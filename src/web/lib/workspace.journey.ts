// What the journey card says, in plain words: step labels, time left, the bar and which request shows first. Pure; the host sends the data.
import type { Journey, JourneyEta, JourneyStepState } from "../../board/journey.types.ts";
import { dismissedMark } from "./dismissed.ts";
import { fmtInt, fmtRelative } from "./format.ts";
import { taskWhy } from "./host.words.ts";
import { DAY_MS, sectionOf, sentenceOf, type Sentence } from "./requests.smart.ts";
import { heldWord, REQUEST_WORDS } from "./requests.words.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    step: { done: "Done", now: "In progress", checking: "Being checked", next: "Up next", waiting: "Waiting for you", stuck: "Stuck" },
    journey: { working: "Working", waiting: "Waiting for you", done: "Done", stuck: "Stuck", paused: "Paused", next: "Up next" },
    minutes: (m: number) => `${m} min`, hours: (h: number) => `${h} h`, hoursMinutes: (h: number, m: number) => `${h} h ${m} min`,
    range: (lo: number, hi: number) => `${lo}–${hi} min`, left: (range: string, atLeast: boolean) => `${atLeast ? "At least" : "About"} ${range} left`,
    allDone: (total: number) => `All ${total} ${total === 1 ? "step" : "steps"} done`, notStarted: "Not started", progress: (done: number, total: number) => `${done} of ${total} done`,
    paused: "Paused until you answer", stepOf: (n: number, total: number) => `step ${n} of ${total}`,
    heldIdle: "Nobody is working on it.",
  },
  {
    step: { done: "Selesai", now: "Sedang berjalan", checking: "Sedang diperiksa", next: "Berikutnya", waiting: "Menunggu Anda", stuck: "Macet" },
    journey: { working: "Bekerja", waiting: "Menunggu Anda", done: "Selesai", stuck: "Macet", paused: "Dijeda", next: "Berikutnya" },
    minutes: (m) => `${fmtInt(m)} mnt`, hours: (h) => `${fmtInt(h)} jam`, hoursMinutes: (h, m) => `${fmtInt(h)} jam ${fmtInt(m)} mnt`,
    range: (lo, hi) => `${fmtInt(lo)}–${fmtInt(hi)} mnt`, left: (range, atLeast) => `${atLeast ? "Paling tidak" : "Sekitar"} ${range} lagi`,
    allDone: (total) => `Semua ${fmtInt(total)} langkah selesai`, notStarted: "Belum dimulai", progress: (done, total) => `${fmtInt(done)} dari ${fmtInt(total)} selesai`,
    paused: "Dijeda sampai Anda menjawab", stepOf: (n, total) => `langkah ${fmtInt(n)} dari ${fmtInt(total)}`,
    heldIdle: "Tidak ada yang mengerjakannya.",
  },
);

/** A request with no steps of its own: none yet, or itself as the only one. */
export const isOwnStep = (j: Pick<Journey, "total" | "steps" | "title">): boolean => j.total === 0 || (j.total === 1 && j.steps[0]?.title === j.title);

/**
 * How far the card's scroll box moves to show an opened row: the least that shows all of it, else its top to the box's top.
 * `top` is the row's place under the box's top edge, `room` the box's height.
 */
export const revealDelta = (top: number, height: number, room: number): number => (top < 0 || height > room ? top : Math.max(0, top + height - room));

/**
 * The second line of a request's row. `percent` counts finished steps only and always stands beside "step n of m"; a request that is
 * its own only step (or has none yet) has no share to show (null), only what happens now.
 */
export function progressOf(j: Journey): { percent: number | null; text: string } {
  if (isOwnStep(j)) {
    const step = j.steps[0];
    // A held request's badge already says why it rests.
    const now = j.waiting[0] ?? (j.held ? SAY().heldIdle : (step?.why ? taskWhy(step.why) : undefined) ?? (j.work?.detail ? taskWhy(j.work.detail) : step?.who));
    return { percent: null, text: now ?? (isChecked(j) ? stepWord("checking") : j.total === 0 || j.state === "next" ? SAY().notStarted : journeyWord(j.state)) };
  }
  const percent = Math.round((j.done / j.total) * 100);
  const current = j.steps.find((s) => s.state === "now") ?? j.steps.find((s) => s.state === "checking");
  // With nothing under way the row's badge already says the state: the line says how much is finished.
  return { percent, text: `${percent}% · ${current ? `${SAY().stepOf(Math.min(j.done + 1, j.total), j.total)} · ${current.title}` : SAY().progress(j.done, j.total)}` };
}

/** The name on a request's row: a given short name, else the whole title (the host's fallback name is its first words, cut mid-phrase). */
export const rowName = (title: string, name: string | undefined): string =>
  !name || title.replace(/\s+/g, " ").trim().startsWith(name) ? title : name;

export const stepWord = (state: JourneyStepState): string => SAY().step[state];
export const journeyWord = (state: Journey["state"]): string => SAY().journey[state];

type JourneyFacts = Pick<Journey, "state" | "waiting" | "held" | "work" | "updatedAt" | "askedAt">;

/** Finished and being checked. The board sends such a request as "paused" with this reason: nobody builds, yet it does not rest. */
export const isChecked = (j: Pick<Journey, "work">): boolean => j.work?.reason === "check";

/** The journey as the "My requests" card knows it, so its rules decide here too. */
function rowOf(j: JourneyFacts, now: number): Parameters<typeof sentenceOf>[0] {
  const moved = { movedAt: Math.max(j.updatedAt, j.askedAt), updatedAt: j.updatedAt };
  if (j.waiting.length > 0) return { ...moved, state: "waiting" };
  if (j.held) return { ...moved, state: j.held.until === null ? "kept" : "later" };
  if (!isChecked(j)) return { ...moved, state: j.state };
  // Left unchecked for a day it is his to check, as the host says of the card's row (board/requests.host.ts).
  return { ...moved, state: "checking", ...(now - moved.movedAt >= DAY_MS && { yourCheck: true as const }) };
}

/** The sentence the "My requests" card says of this request (it chooses its icon and colour); `lying`: shown as a danger there. */
export function journeyKind(j: JourneyFacts, now: number): { kind: Sentence; lying: boolean } {
  const row = rowOf(j, now);
  return { kind: sentenceOf(row, now), lying: sectionOf(row, now) === "lying" };
}

/** A request's state in the words of the "My requests" card; the three live states in one word. */
export function journeyLabel(j: JourneyFacts, now: number): string {
  const { kind } = journeyKind(j, now);
  const t = REQUEST_WORDS().sentence;
  if (kind === "later" || kind === "kept") return heldWord(j.held?.until ?? null);
  if (kind === "reviewing" || kind === "turn" || kind === "paused") return t[kind];
  if (kind === "checking") return t.checking(false);
  if (kind === "still") return t.still(null);
  return journeyWord(kind === "cancelled" ? "done" : kind);
}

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
/** His own choice; null while he has made none. */
export const readFolded = (): boolean | null => { const mark = foldedCard.get(); return mark === null ? null : mark === "1"; };
export const saveFolded = (folded: boolean): void => void foldedCard.set(folded ? "1" : "0");

/** The time line under the head: paused while waiting on the owner, the measured time left while it runs, else nothing. */
export function timeText(j: Pick<Journey, "state" | "eta" | "waiting">): string | null {
  if (j.state === "done") return null;
  // While the request waits on the owner the time left means nothing.
  if (j.state === "waiting" || j.waiting.length > 0) return SAY().paused;
  return etaText(j.eta);
}

/** Live requests only: the one that needs the owner first, then stuck, then the newest; put-off and kept ones last. */
export function orderJourneys(journeys: readonly Journey[] | undefined): Journey[] {
  const rank = (j: Journey) => (j.held ? 3 : j.state === "waiting" || j.waiting.length ? 0 : j.state === "stuck" ? 1 : 2);
  return (journeys ?? []).filter(isLiveJourney).sort((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt);
}

/** "5m ago" for a millisecond epoch. */
export const agoText = (at: number, now: number): string => fmtRelative(new Date(at).toISOString(), now);
