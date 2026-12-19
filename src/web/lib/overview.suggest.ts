import type { Step } from "../../board/board.types.ts";
import type { JobRun, JobView } from "./jobs.client.ts";
import { browserName, needsYouReason, type BrowserSession } from "./browser.view.ts";
import { hashHref } from "./hash.route.ts";
import { isDueNow, type Reminder } from "./reminders.client.ts";
import { stripTaskId } from "./task.title.ts";

// The Overview's "Next up": fixed rules over state the page already reads (no LLM). They only offer; the owner clicks.

/** At most this many show at once; the rest wait behind "Show more". */
export const NEXT_UP_SHOWN = 3;

export type NextAct =
  | { kind: "open"; href: string }
  | { kind: "done"; reminder: Reminder }
  | { kind: "snooze"; reminder: Reminder }
  | { kind: "retry"; job: JobView };
export interface NextAction { label: string; act: NextAct }
/** One thing that needs the owner: what, why, at most 2 actions. `key` changes when the thing does (a new failed run comes back after a dismiss). */
export interface NextItem { key: string; tone: "warning" | "danger"; text: string; detail?: string; actions: NextAction[] }

export interface NextInputs {
  now: number;
  /** Open reminders. */
  reminders: readonly Reminder[];
  jobs: readonly JobView[];
  lastRun: (jobId: string) => JobRun | undefined;
  /** The Work board's steps (review and blocked tasks). */
  steps: readonly Step[];
  /** Approvals and policy requests waiting for the owner. */
  approvals: number;
  browsers: readonly BrowserSession[];
  /** Where a task opens (the Tasks tab of this chat). */
  taskHref: (stepId: string) => string;
}

const FAILED: ReadonlySet<JobRun["status"]> = new Set(["failed", "timeout"]);
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Urgency, most urgent first: a waiting agent is blocked on the owner; a reminder or a review can wait a little. */
const RANK = { approval: 0, browser: 1, blocked: 2, job: 3, reminder: 4, review: 5 } as const;

/** Everything that needs the owner now, most urgent first; within a rule the oldest first. */
export function nextUp({ now, reminders, jobs, lastRun, steps, approvals, browsers, taskHref }: NextInputs): NextItem[] {
  const out: { rank: number; at: number; item: NextItem }[] = [];
  const add = (rank: number, at: number, item: NextItem) => out.push({ rank, at, item });
  if (approvals > 0) {
    add(RANK.approval, 0, { key: `approvals:${approvals}`, tone: "warning", text: `${plural(approvals, "request waits", "requests wait")} for your answer`, actions: [{ label: "Open", act: { kind: "open", href: hashHref("/managers") } }] });
  }
  for (const s of browsers) {
    const why = needsYouReason(s);
    if (why) add(RANK.browser, s.createdAt, { key: `browser:${s.id}:${why}`, tone: "warning", text: `${browserName(s)} needs you`, detail: why, actions: [{ label: "Open", act: { kind: "open", href: hashHref("/browser", { session: s.id }) } }] });
  }
  for (const s of steps) {
    if (s.state === "blocked") add(RANK.blocked, 0, { key: `blocked:${s.id}`, tone: "danger", text: `Stuck: ${stripTaskId(s.text)}`, detail: s.why, actions: [{ label: "Open", act: { kind: "open", href: taskHref(s.id) } }] });
    if (s.state === "review") add(RANK.review, 0, { key: `review:${s.id}`, tone: "warning", text: `Ready to check: ${stripTaskId(s.text)}`, actions: [{ label: "Open", act: { kind: "open", href: taskHref(s.id) } }] });
  }
  for (const j of jobs) {
    const r = lastRun(j.id);
    if (!r || !FAILED.has(r.status)) continue;
    add(RANK.job, Date.parse(r.startedAt) || 0, {
      key: `job:${j.id}:${r.id}`, tone: "danger", text: `${r.status === "timeout" ? "Job timed out" : "Job failed"}: ${j.brief}`,
      actions: [{ label: "Run now", act: { kind: "retry", job: j } }, { label: "Open", act: { kind: "open", href: hashHref(`/jobs/${j.id}`) } }],
    });
  }
  for (const r of reminders) {
    if (!isDueNow(r, now)) continue;
    add(RANK.reminder, Date.parse(r.due), { key: `reminder:${r.id}:${r.due}`, tone: "warning", text: `Due: ${r.text}`, actions: [{ label: "Done", act: { kind: "done", reminder: r } }, { label: "Snooze 1h", act: { kind: "snooze", reminder: r } }] });
  }
  return out.sort((a, b) => a.rank - b.rank || a.at - b.at).map((x) => x.item);
}

/** Dismissed suggestions are remembered for the browser tab's session only. */
export const NEXT_UP_DISMISS_KEY = "cm.nextUp.dismissed";

export function readDismissed(): Set<string> {
  if (typeof sessionStorage === "undefined") return new Set();
  try { return new Set(JSON.parse(sessionStorage.getItem(NEXT_UP_DISMISS_KEY) ?? "[]") as string[]); }
  catch { return new Set(); } // unreadable or foreign value: start with none dismissed
}

export function writeDismissed(keys: ReadonlySet<string>): void {
  if (typeof sessionStorage === "undefined") return;
  try { sessionStorage.setItem(NEXT_UP_DISMISS_KEY, JSON.stringify([...keys])); }
  catch (e) { console.warn(`next up: could not remember a dismiss: ${(e as Error).message}`); }
}
