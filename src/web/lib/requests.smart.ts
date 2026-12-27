// The rules of "My requests" (docs/plans/smart-request-cards.md): where a row stands, in what order, how long it has lain, what it
// says and the one obvious move. Pure; the words and the drawing are elsewhere.
import { NEWEST_ROWS, type RequestRow } from "../../tasks/requests.types.ts";

export const DAY_MS = 86_400_000;
/** From these ages an open row nobody works on is shown as a warning, then as a danger. */
export const STILL_WARNING_MS = DAY_MS;
export const STILL_DANGER_MS = 3 * DAY_MS;

export const SECTIONS = ["needs", "lying", "running", "check", "next", "held", "finished"] as const;
export type Section = (typeof SECTIONS)[number];
export type StillTone = "neutral" | "warning" | "danger";
export type Sentence = "waiting" | "stuck" | "working" | "still" | "checking" | "reviewing" | "turn" | "paused" | "later" | "kept" | "done" | "cancelled";
/** A row can also be a message not noted yet; a journey never is one. */
export type RowSentence = Sentence | "received";
export type MainAction = "answer" | "continue" | "accept";

/** When he last wrote about it; a host that sends no `saidAt` knows only when he asked. */
export const saidOf = (r: Pick<RequestRow, "askedAt" | "saidAt">): number => Math.max(r.askedAt, r.saidAt ?? 0);

/** The requests he wrote about last, whatever their state, newest first: they stand above the sections. */
export const newestRows = (rows: readonly RequestRow[]): RequestRow[] => [...rows].sort((a, b) => saidOf(b) - saidOf(a)).slice(0, NEWEST_ROWS);

/** A host that sends no `movedAt` counts a row as moved when it was last written. */
export const movedOf = (r: Pick<RequestRow, "movedAt" | "updatedAt">): number => r.movedAt ?? r.updatedAt;

type Row = Pick<RequestRow, "state" | "yourCheck" | "movedAt" | "updatedAt">;

/** Finished, and its manager is checking it: not his turn unless the host says nobody else can (`yourCheck`). */
export const atManager = (r: Pick<RequestRow, "state" | "yourCheck">): boolean => r.state === "checking" && !r.yourCheck;

/** Nobody works on it, it is not held or closed, and nothing moved for a day. */
const lies = (r: Row, now: number): boolean =>
  (r.state === "next" || r.state === "received" || r.state === "paused") && now - movedOf(r) >= STILL_WARNING_MS;

export function sectionOf(r: Row, now: number): Section {
  if (r.state === "waiting") return "needs";
  if (r.state === "stuck" || lies(r, now)) return "lying";
  if (r.state === "working" || atManager(r)) return "running";
  if (r.state === "checking") return "check";
  if (r.state === "later" || r.state === "kept") return "held";
  if (r.state === "done" || r.state === "cancelled") return "finished";
  return "next";
}

/** No priority sent: after every row that has one. */
const NO_PRIORITY = Number.MAX_SAFE_INTEGER;
const until = (r: RequestRow) => r.decision?.until ?? Number.MAX_SAFE_INTEGER;
const longestStill = (a: RequestRow, b: RequestRow) => movedOf(a) - movedOf(b);

const WITHIN: Record<Section, (a: RequestRow, b: RequestRow) => number> = {
  needs: longestStill,
  lying: (a, b) => Number(b.state === "stuck") - Number(a.state === "stuck") || longestStill(a, b),
  running: (a, b) => movedOf(b) - movedOf(a),
  check: (a, b) => movedOf(b) - movedOf(a),
  // The order the host numbers the places in (`RequestRow.queue`).
  next: (a, b) => Number(b.status === "in_progress") - Number(a.status === "in_progress") || (a.priority ?? NO_PRIORITY) - (b.priority ?? NO_PRIORITY) || a.askedAt - b.askedAt || (a.id ?? 0) - (b.id ?? 0),
  held: (a, b) => Number(a.state === "kept") - Number(b.state === "kept") || until(a) - until(b),
  finished: (a, b) => (b.closedAt ?? b.updatedAt) - (a.closedAt ?? a.updatedAt),
};

/** Sections in their order, each in its own. */
export function smartOrder(rows: readonly RequestRow[], now: number): RequestRow[] {
  const rank = (r: RequestRow) => SECTIONS.indexOf(sectionOf(r, now));
  return [...rows].sort((a, b) => rank(a) - rank(b) || WITHIN[sectionOf(a, now)](a, b));
}

/**
 * The fixed slot: how long an open row has not moved, or how long a closed one took. Undefined when an older host sends no
 * `movedAt`, and on a closed row without its time.
 */
export type Still = { kind: "still"; ms: number; since: number; tone: StillTone } | { kind: "took"; ms: number; since: number };

export function stillOf(r: Pick<RequestRow, "state" | "yourCheck" | "movedAt" | "askedAt" | "closedAt">, now: number): Still | undefined {
  if (r.state === "done" || r.state === "cancelled") return r.closedAt === null ? undefined : { kind: "took", ms: r.closedAt - r.askedAt, since: r.closedAt };
  if (r.movedAt === undefined) return undefined;
  const ms = Math.max(0, now - r.movedAt);
  const calm = r.state === "working" || atManager(r) || r.state === "later" || r.state === "kept";
  const tone = calm || ms < STILL_WARNING_MS ? "neutral" : ms < STILL_DANGER_MS ? "warning" : "danger";
  return { kind: "still", ms, since: r.movedAt, tone };
}

/** From this length a text that only starts another one is taken as its cut; shorter, it is a word of its own. */
const CUT_MIN_CHARS = 20;

/** Whether `what` only says `title` again: the same after trim and case, or one is the cut start of the other. */
export function repeats(what: string, title: string): boolean {
  const plain = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();
  const [a, b] = [plain(what), plain(title)];
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  const start = short.replace(/(…|\.\.\.)$/, "").trimEnd();
  return short === long || (long.startsWith(start) && start !== "" && (start !== short || short.length >= CUT_MIN_CHARS));
}

/** Which one sentence the row says. It reads the request's state only, so it never disagrees with the row's place. */
export function sentenceOf(r: Row, now: number): Sentence {
  if (r.state === "paused") return "paused";
  if (lies(r, now)) return "still";
  if (r.state === "next" || r.state === "received") return "turn";
  return atManager(r) ? "reviewing" : r.state;
}

/** What a row of "My requests" says: a message not noted yet has its own words, also once it lies. */
export const rowSentence = (r: Row, now: number): RowSentence => (r.state === "received" ? "received" : sentenceOf(r, now));

/** The one obvious move; null for work under way, waiting its turn and closed rows, and for a message not filed yet. */
export function mainAction(r: Pick<RequestRow, "id" | "state" | "status" | "yourCheck" | "movedAt" | "updatedAt">, now: number): MainAction | null {
  if (r.id === null || !r.status) return null;
  if (r.state === "waiting") return "answer";
  if (r.state === "checking") return atManager(r) ? null : "accept";
  const resumable = r.state === "stuck" || r.state === "paused" || r.state === "later" || r.state === "kept" || lies(r, now);
  return resumable && r.status !== "done" ? "continue" : null;
}
