import { BRIEF_MAX, MIN_EVERY_MIN, TITLE_MAX } from "../../jobs/job.limits.ts";
import { AT_RE, nextDue } from "../../jobs/job.next.ts";
import type { ScheduleSuggestion } from "../../habits/habits.types.ts";
import type { AskCheck, AskDeliver, AskNeed, AskReading, JobSchedule } from "../../jobs/job.types.ts";
import { words } from "../../lang/lang.ts";
import { sendJson } from "./api.write.ts";
import { browserTimeZone, MON_FRI } from "./job.schedule.ts";
import { tomorrowKey } from "./job.when.words.ts";
import { JOBS_PATH, jobTitle, writeJob, type JobView } from "./jobs.client.ts";

// The model of "New job" as one sentence (docs/plans/schedule-one-sentence.md, part D): the card as one plain object and
// the requests (read, check, save).

const SAY = words(
  {
    time: "Pick a time.", day: "Pick at least one day.", monthDay: "A date from 1 to 31.", date: "Pick a date.", past: "That time has passed.",
    gap: (min: number) => `Whole minutes, at least ${min}.`,
  },
  {
    time: "Pilih jam.", day: "Pilih minimal satu hari.", monthDay: "Tanggal 1 sampai 31.", date: "Pilih tanggal.", past: "Waktu itu sudah lewat.",
    gap: (min) => `Menit bulat, minimal ${min}.`,
  },
);

export const WHEN_KINDS = ["daily", "weekdays", "days", "monthly", "once", "every"] as const;
export type WhenKind = (typeof WHEN_KINDS)[number];
/** The "when" chip as typed: it may be half filled while he changes it. */
export interface WhenEdit { kind: WhenKind; at: string; more: string[]; days: number[]; monthDay: string; on: string; every: string }

export interface AskCard {
  /** The sentence this card was read from: the box holding anything else makes the card stale. */
  of: string;
  title: string;
  when: WhenEdit;
  tz: string;
  deliver: AskDeliver;
  needs: AskNeed[];
  project: string;
  /** A project he named that is not there. */
  unknown?: string;
  checks: AskCheck[];
  note?: string;
}

export const SENTENCE_MIN = 2;
export const canRead = (text: string): boolean => text.trim().length >= SENTENCE_MIN && text.trim().length <= BRIEF_MAX;

const DEFAULT_AT = "07:00";
const DEFAULT_EVERY = "60";

export function whenOf(s: JobSchedule, now = new Date()): WhenEdit {
  const kind: WhenKind = s.every !== undefined ? "every" : s.on ? "once" : s.monthDay ? "monthly"
    : !s.days?.length || s.days.length === 7 ? "daily" : s.days.join() === MON_FRI.join() ? "weekdays" : "days";
  return {
    kind, at: s.at ?? DEFAULT_AT, more: [...(s.more ?? [])], days: s.days?.length ? [...s.days] : [1],
    monthDay: String(s.monthDay ?? 1), on: s.on ?? tomorrowKey(s.tz, now), every: String(s.every ?? DEFAULT_EVERY),
  };
}

export function scheduleFrom(w: WhenEdit, tz: string, now = new Date()): { schedule: JobSchedule } | { error: string } {
  const t = SAY();
  if (w.kind === "every") {
    const every = Number(w.every);
    return Number.isInteger(every) && every >= MIN_EVERY_MIN ? { schedule: { every, tz } } : { error: t.gap(MIN_EVERY_MIN) };
  }
  const more = w.kind === "once" ? [] : w.more;
  if (![w.at, ...more].every((x) => AT_RE.test(x))) return { error: t.time };
  const extra = [...new Set(more)].filter((x) => x !== w.at).sort();
  const base: JobSchedule = { at: w.at, tz, ...(extra.length ? { more: extra } : {}) };
  if (w.kind === "weekdays") return { schedule: { ...base, days: MON_FRI } };
  if (w.kind === "days") return w.days.length ? { schedule: { ...base, ...(w.days.length < 7 ? { days: [...w.days].sort((a, b) => a - b) } : {}) } } : { error: t.day };
  if (w.kind === "monthly") {
    const monthDay = Number(w.monthDay);
    return Number.isInteger(monthDay) && monthDay >= 1 && monthDay <= 31 ? { schedule: { ...base, monthDay } } : { error: t.monthDay };
  }
  if (w.kind === "once") {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(w.on)) return { error: t.date };
    const schedule = { ...base, on: w.on };
    return nextDue(schedule, now) > now ? { schedule } : { error: t.past };
  }
  return { schedule: base };
}

export function cardOf(of: string, reading: Exclude<AskReading, { cannot: unknown }>, checks: AskCheck[]): AskCard {
  const project = checks.find((c) => c.need === "project");
  return {
    of, title: reading.title, when: whenOf(reading.schedule), tz: reading.schedule.tz, deliver: reading.deliver, needs: reading.needs, project: reading.project,
    ...(!reading.project && project && !project.ok && project.name ? { unknown: project.name } : {}),
    checks, ...(reading.note ? { note: reading.note } : {}),
  };
}

/** What the sheet starts with instead of an empty box: a filled card (`id`: the saved job it changes), a sentence to read, or a habit. */
export type AskStart = { card: AskCard; id?: string } | { read: string } | { habit: ScheduleSuggestion };

/** A saved ask job as the card it was saved from. */
export function cardOfJob(job: JobView): AskCard {
  const schedule = job.schedule ?? { at: DEFAULT_AT, tz: browserTimeZone() };
  return {
    of: job.brief.trim(), title: job.title ?? jobTitle(job), when: whenOf(schedule), tz: schedule.tz,
    deliver: job.deliver ?? "app", needs: job.needs ?? [], project: job.project, checks: [],
  };
}

/** The card for a request he keeps repeating: nothing is read, his words are the sentence. */
export function cardOfHabit(h: ScheduleSuggestion): AskCard {
  const tz = browserTimeZone();
  const days = h.rhythm === "weekdays" ? MON_FRI : h.rhythm === "weekly" ? [h.weekday] : undefined;
  return {
    of: h.brief.trim(), title: h.title.slice(0, TITLE_MAX).trim(), when: whenOf({ at: h.at, tz, ...(days ? { days } : {}) }), tz,
    deliver: "app", needs: h.project ? ["project"] : [], project: h.project, checks: [],
  };
}

/** The card with the new project: a chosen one is needed, Central needs none, and a name that was not found is dropped. */
export function withProject(card: AskCard, project: string): AskCard {
  const { unknown: _gone, ...rest } = card;
  const others = card.needs.filter((n) => n !== "project");
  return { ...rest, project, needs: project ? [...others, "project"] : others };
}

/** Checks the card shows: `claude` only when missing, and `web` only with a working Claude. */
export const shownChecks = (checks: AskCheck[]): AskCheck[] => checks.filter((c) => (c.need === "claude" ? !c.ok : c.need !== "web" || c.ok));
export const isMissing = (checks: AskCheck[]): boolean => checks.some((c) => !c.ok);

export const readSentence = (text: string) => sendJson<{ reading: AskReading; checks: AskCheck[] }>("POST", `${JOBS_PATH}/read`, { text }, "*");
export const checkCard = (c: Pick<AskCard, "deliver" | "needs" | "project">) =>
  sendJson<{ checks: AskCheck[] }>("POST", `${JOBS_PATH}/check`, { deliver: c.deliver, needs: c.needs, project: c.project }, "*");
const jobBody = (card: AskCard, schedule: JobSchedule) => ({ type: "ask", brief: card.of, title: card.title, schedule, deliver: card.deliver, needs: card.needs, project: card.project });
export const saveCard = async (card: AskCard, schedule: JobSchedule): Promise<JobView> => (await writeJob("POST", JOBS_PATH, jobBody(card, schedule))).job;
/** A job that is not saved and runs once, so he sees the answer first. */
export const tryCard = (card: AskCard, schedule: JobSchedule) => writeJob("POST", JOBS_PATH, { ...jobBody(card, schedule), trial: true });

/** Which of the card's chips differ from what a job or an answer was made with. */
export const chipsChanged = (from: AskCard, to: AskCard): boolean =>
  JSON.stringify(from.when) !== JSON.stringify(to.when) || from.deliver !== to.deliver || from.project !== to.project || from.needs.join() !== to.needs.join();

/** Brings a job up to the card, sending only what changed. Nothing changed sends nothing and returns undefined. */
export async function patchJob(id: string, from: AskCard, to: AskCard, schedule: JobSchedule): Promise<JobView | undefined> {
  const patch = {
    ...(from.of !== to.of ? { brief: to.of } : {}),
    ...(from.title !== to.title ? { title: to.title } : {}),
    ...(JSON.stringify(from.when) !== JSON.stringify(to.when) ? { schedule } : {}),
    ...(from.deliver !== to.deliver ? { deliver: to.deliver } : {}),
    ...(from.project !== to.project ? { project: to.project } : {}),
    ...(from.needs.join() !== to.needs.join() ? { needs: to.needs } : {}),
  };
  if (!Object.keys(patch).length) return undefined;
  return (await writeJob("PATCH", `${JOBS_PATH}/${id}`, patch)).job;
}

const KEPT = "cm.jobs.ask";
const store = (): Storage | null => (typeof sessionStorage === "undefined" ? null : sessionStorage);
/** The unsent sentence, kept for this tab. */
export const loadSentence = (): string => store()?.getItem(KEPT) ?? "";
export const keepSentence = (text: string): void => (text ? store()?.setItem(KEPT, text) : store()?.removeItem(KEPT));
