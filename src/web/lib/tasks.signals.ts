// What needs the owner on the Tasks page: unfiled messages with a suggested filing, reviews to accept or send back, tasks
// nobody works on and tasks nobody was told about. Pure: no React, no fetch.
import { bestContained } from "../../tasks/tasks.link.ts";
import { isOpen, taskRef, type InboxItem, type Task, type TaskListItem } from "../../tasks/tasks.types.ts";
import { isDocCard } from "./tasks.docs.ts";
import { stripTaskId } from "./task.title.ts";
import { suggestTitle, unfiled } from "./tasks.inbox.ts";
import { mergeNotDetected } from "./tasks.view.ts";

/** In progress with no worker run for this long: the manager gets a nudge. */
export const STUCK_MS = 15 * 60_000;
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

/** One card of the "Needs you" strip: what it is about, the reason in one line, and its main action. */
export type Attention =
  | { kind: "inbox"; key: string; reason: string; item: InboxItem; suggest: InboxSuggestion }
  | { kind: "review" | "stuck" | "over" | "unassigned"; key: string; reason: string; task: TaskListItem };

/** Whether a task is real work on the board (not a research/plan document or a plan step). */
const isWork = (t: Pick<TaskListItem, "kind">) => !isDocCard(t) && t.kind !== "step";

/** Elapsed minutes since the task started, or null when it has not. */
export const elapsedMin = (t: Pick<TaskListItem, "startedAt">, now: number): number | null =>
  (t.startedAt == null ? null : Math.max(0, Math.floor((now - t.startedAt) / MINUTE_MS)));

/**
 * What needs the owner, most urgent first: reviews (oldest first; a stale one says the merge was not seen), inbox messages,
 * in-progress tasks no worker ever ran for STUCK_MS, tasks past OVER_EST_FACTOR × their estimate, then open tasks with no manager.
 */
export function attention(items: readonly TaskListItem[], inbox: readonly InboxItem[], now: number): Attention[] {
  const work = items.filter((t) => isWork(t) && isOpen(t.status));
  const open = work.filter((t) => t.status !== "review");
  const byAge = (a: TaskListItem, b: TaskListItem) => a.updatedAt - b.updatedAt || a.id - b.id;
  const out: Attention[] = [];
  for (const t of work.filter((x) => x.status === "review").sort(byAge)) {
    out.push({ kind: "review", key: `review:${t.id}`, task: t, reason: mergeNotDetected(t, now) ? "Waiting for review over a day; the merge was not seen" : "Ready for your review" });
  }
  for (const item of unfiled(inbox)) {
    const suggest = inboxSuggestion(item.text, open);
    const reason = suggest.action === "merge" ? `Looks like ${taskRef(suggest.into.id)} ${stripTaskId(suggest.into.title)}` : suggest.action === "question" ? "Looks like a question" : "New message to file";
    out.push({ kind: "inbox", key: `inbox:${item.id}`, item, suggest, reason });
  }
  for (const t of work.filter((x) => x.status === "in_progress").sort(byAge)) {
    const est = t.estMin;
    const el = elapsedMin(t, now);
    if (t.runs === 0 && now - t.updatedAt > STUCK_MS && t.managerId) out.push({ kind: "stuck", key: `stuck:${t.id}`, task: t, reason: `In progress, no worker for ${Math.round(STUCK_MS / MINUTE_MS)} min` });
    else if (est != null && est > 0 && el != null && el > est * OVER_EST_FACTOR) out.push({ kind: "over", key: `over:${t.id}`, task: t, reason: `Over estimate: ${el} min of ${est} min` });
  }
  for (const t of work.filter((x) => !x.managerId && (x.status === "todo" || x.status === "in_progress")).sort(byAge)) {
    out.push({ kind: "unassigned", key: `unassigned:${t.id}`, task: t, reason: "Nobody was told" });
  }
  return out;
}
