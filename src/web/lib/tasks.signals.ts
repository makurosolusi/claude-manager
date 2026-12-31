// "For the team" on the Tasks page: unfiled messages with a suggested filing, reviews to accept or send back, tasks nobody works on
// and tasks nobody was told about. None of it is counted as waiting on the owner (needs.store.ts is). Pure: no React, no fetch.
import { stuck } from "../../board/work.state.ts";
import { OWNER_ASSIGNEE } from "../../host/drive.rules.ts";
import { bestContained } from "../../tasks/tasks.link.ts";
import { isOpen, isOwnRequest, taskRef,type InboxItem, type Task, type TaskListItem } from "../../tasks/tasks.types.ts";
import { isDocCard } from "./tasks.docs.ts";
import { stripTaskId } from "./task.title.ts";
import { suggestTitle, unfiled } from "./tasks.inbox.ts";
import { mergeNotDetected } from "./tasks.view.ts";
import { checkingText, yourCheckText } from "./tasks.verdict.ts";
import { words } from "../../lang/lang.ts";
import { fmtInt } from "./format.ts";

const SAY = words(
  {
    notSeen: "Waiting for review over a day; the merge was not seen", like: (what: string) => `Looks like ${what}`,
    question: "Looks like a question", file: "New message to file", over: (el: number, est: number) => `Over estimate: ${el} min of ${est} min`, nobody: "Nobody was told",
    stuckIdle: (span: string) => `In progress, no helper running for ${span}`, stuckLive: (span: string) => `Helper running, no update for ${span}`,
    minutes: (n: number) => `${n} min`, hours: (n: number) => `${n} ${n === 1 ? "hour" : "hours"}`, days: (n: number) => `${n} ${n === 1 ? "day" : "days"}`,
  },
  {
    notSeen: "Perlu dicek sudah lebih dari sehari; merge belum terlihat", like: (what) => `Mirip ${what}`,
    question: "Sepertinya pertanyaan", file: "Pesan baru untuk dicatat", over: (el, est) => `Melewati perkiraan: ${fmtInt(el)} mnt dari ${fmtInt(est)} mnt`, nobody: "Belum ada yang diberi tahu",
    stuckIdle: (span) => `Sedang dikerjakan, tanpa helper selama ${span}`, stuckLive: (span) => `Helper berjalan, tanpa kabar selama ${span}`,
    minutes: (n) => `${fmtInt(n)} menit`, hours: (n) => `${fmtInt(n)} jam`, days: (n) => `${fmtInt(n)} hari`,
  },
);

/** Minutes in the largest unit that fits, whole units only ("19 days"). */
function span(min: number): string {
  if (min < 60) return SAY().minutes(min);
  return min < 24 * 60 ? SAY().hours(Math.floor(min / 60)) : SAY().days(Math.floor(min / (24 * 60)));
}

/** Elapsed time over this many times the estimate counts as over estimate. */
export const OVER_EST_FACTOR = 1.5;
const MINUTE_MS = 60_000;

/** How the owner should file an inbox message: merge into a matching open task, a plain question, or a new task with this title. */
export type InboxSuggestion = { action: "merge"; into: { id: number; title: string } } | { action: "question" } | { action: "file"; title: string };

/** The suggested filing of `text` against the open tasks (`bestContained`); a message ending in "?" is a question. */
export function inboxSuggestion(text: string, open: readonly Task[]): InboxSuggestion {
  const match = bestContained(open, text);
  if (match) return { action: "merge", into: { id: match.id, title: match.title } };
  if (text.trim().endsWith("?")) return { action: "question" };
  return { action: "file", title: suggestTitle(text) };
}

/** One card of the "For the team" strip: what it is about, the reason in one line, and its main action. */
export type Attention =
  | { kind: "inbox"; key: string; reason: string; item: InboxItem; suggest: InboxSuggestion }
  | { kind: "review" | "stuck" | "over" | "unassigned"; key: string; reason: string; task: TaskListItem; /** The manager checks it: nothing is asked of the owner. */ quiet?: true };

/** Whether a task is real work on the board (not a research/plan document or a plan step). */
const isWork = (t: Pick<TaskListItem, "kind">) => !isDocCard(t) && t.kind !== "step";

/** Elapsed minutes since the task started, or null when it has not. */
export const elapsedMin = (t: Pick<TaskListItem, "startedAt">, now: number): number | null =>
  (t.startedAt == null ? null : Math.max(0, Math.floor((now - t.startedAt) / MINUTE_MS)));

/** Who checks a task in review, as its details say it; only work that is not his request can be a missed merge. */
function reviewSays(t: TaskListItem, now: number): { reason: string; quiet?: true } {
  const own = isOwnRequest(t);
  // An older host sends no `yourCheck`: a request without a chat is then taken as his.
  if ("yourCheck" in t ? t.yourCheck : own && !t.managerId) return { reason: yourCheckText() };
  if (!own && mergeNotDetected(t, now)) return { reason: SAY().notSeen };
  return { reason: checkingText(t.assigneeName ?? t.assigneeRole ?? undefined, t.why, t.waitsOnYou), quiet: true };
}

/**
 * What stands still, most urgent first: reviews (oldest first; a stale one says the merge was not seen), inbox messages,
 * stuck in-progress tasks (`stuck`), tasks past OVER_EST_FACTOR × their estimate, then open tasks with no manager.
 */
export function attention(items: readonly TaskListItem[], inbox: readonly InboxItem[], now: number): Attention[] {
  const work = items.filter((t) => isWork(t) && isOpen(t.status));
  const open = work.filter((t) => t.status !== "review");
  const byAge = (a: TaskListItem, b: TaskListItem) => a.updatedAt - b.updatedAt || a.id - b.id;
  const out: Attention[] = [];
  // One parked on him waits in "Needs you", with the same buttons.
  for (const t of work.filter((x) => x.status === "review" && x.assigneeName !== OWNER_ASSIGNEE).sort(byAge)) {
    out.push({ kind: "review", key: `review:${t.id}`, task: t, ...reviewSays(t, now) });
  }
  for (const item of unfiled(inbox)) {
    const suggest = inboxSuggestion(item.text, open);
    const reason = suggest.action === "merge" ? SAY().like(`${taskRef(suggest.into.id)} ${stripTaskId(suggest.into.title)}`) : suggest.action === "question" ? SAY().question : SAY().file;
    out.push({ kind: "inbox", key: `inbox:${item.id}`, item, suggest, reason });
  }
  for (const t of work.filter((x) => x.status === "in_progress").sort(byAge)) {
    const est = t.estMin;
    const el = elapsedMin(t, now);
    const s = stuck(t, now);
    if (s && t.managerId) out.push({ kind: "stuck", key: `stuck:${t.id}`, task: t, reason: (s.live ? SAY().stuckLive : SAY().stuckIdle)(span(s.idleMin)) });
    // Real work past the plan makes his request bigger (tasks.size.ts); it is nothing for him to look at.
    else if (!isOwnRequest(t) && est != null && est > 0 && el != null && el > est * OVER_EST_FACTOR) out.push({ kind: "over", key: `over:${t.id}`, task: t, reason: SAY().over(el, est) });
  }
  for (const t of work.filter((x) => !x.managerId && (x.status === "todo" || x.status === "in_progress")).sort(byAge)) {
    out.push({ kind: "unassigned", key: `unassigned:${t.id}`, task: t, reason: SAY().nobody });
  }
  return out;
}
