import type { AuditRow } from "../../server/policy.types.ts";
import type { WindowGap } from "../../server/windows.api.ts";
import type { WorkItem } from "../../work/work.types.ts";
import type { AnswerRow } from "./answer.detail.ts";
import type { DecisionRecord } from "./decisions.client.ts";
import { groupNotices, type NoticeGroup } from "./notice.detail.ts";
import type { HistoryLine } from "./reminders.client.ts";
import { dayKey, dayLabel } from "./telegram.history.client.ts";
import { noWindowGaps } from "./windows.rows.ts";

// Activity "All": the five newest-first sources merged in the browser. A source pages on its own, so an item is
// only shown when nothing older from a source that still has more could land above it (the "safe floor").

export const FEED_SOURCES = ["work", "notices", "decisions", "answers", "reminders"] as const;
export type FeedSource = (typeof FEED_SOURCES)[number];
export type FeedItem = { key: string; at: string } & (
  | { source: "work"; item: WorkItem; /** Equal failed background calls folded into this row. */ times?: number } |{ source: "notices"; group: NoticeGroup } | { source: "notices"; gap: WindowGap } | { source: "decisions"; record: DecisionRecord }
  | { source: "answers"; answer: AnswerRow } | { source: "reminders"; line: HistoryLine });
/** What a source has loaded so far; `done` = nothing older is left; `error` = it failed (counts as done, its items are left out). */
export interface SourceState { items: FeedItem[]; done: boolean; error?: string }

/** Audit rows (newest first, de-duplicated by id when pages drift) as grouped notices. */
export function fromAudit(rows: readonly AuditRow[]): FeedItem[] {
  const seen = new Set<string>();
  const unique = rows.filter((r) => !seen.has(r.id) && !!seen.add(r.id));
  return groupNotices(unique).map((group) => ({ key: `n:${group.row.id}`, at: group.row.ts, source: "notices", group }));
}
/**
 * Windows gaps show among the notices. They arrive all at once while audit rows page, so one older than the oldest
 * loaded row waits for its page: else it would raise the floor of the whole feed.
 */
export function withGaps(notices: FeedItem[], gaps: readonly WindowGap[], done: boolean): FeedItem[] {
  const oldest = done ? -Infinity : Math.min(...notices.map((i) => time(i.at)));
  return [...notices, ...noWindowGaps(gaps).filter((g) => time(g.to) >= oldest).map((gap) => ({ key: `g:${gap.from}`, at: gap.to, source: "notices" as const, gap }))];
}
export const fromWork = (items: readonly WorkItem[]): FeedItem[] => items.map((item) => ({ key: `w:${item.id}`, at: item.at, source: "work", item }));
/** The same problem with another number, id or time (the rule of src/work/work.problems.ts, which the web bundle cannot import). */
const problemKey = (p: Extract<WorkItem, { kind: "problem" }>) => `${p.where}:${p.text.replace(/[\w-]*\d[\w-]*/g, "#")}`;

/** What makes two rows of one day equal; undefined = always its own row. */
const equalKey = (p: WorkItem): string | undefined => {
  if (p.kind === "problem") return problemKey(p);
  return p.kind === "model" && p.state === "failed" ? `model:${p.purpose}:${p.why}` : undefined;
};
const addUsd = (a: number | null, b: number | null) => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));

/**
 * Equal problems, and equal failed background calls (same purpose and reason), of one day become one row, the newest, with
 * their times (and cost) added up. `items` are one day's, newest first.
 */
export function groupProblems(items: readonly FeedItem[]): FeedItem[] {
  const at = new Map<string, number>();
  const out: FeedItem[] = [];
  for (const item of items) {
    const key = item.source === "work" ? equalKey(item.item) : undefined;
    if (item.source !== "work" || key === undefined) {
      out.push(item);
      continue;
    }
    const first = at.get(key);
    if (first === undefined) {
      at.set(key, out.push(item) - 1);
      continue;
    }
    const kept = out[first] as Extract<FeedItem, { source: "work" }>;
    if (kept.item.kind === "problem" && item.item.kind === "problem") out[first] = { ...kept, item: { ...kept.item, times: kept.item.times + item.item.times } };
    else if (kept.item.kind === "model" && item.item.kind === "model") {
      out[first] = { ...kept, times: (kept.times ?? 1) + 1, item: { ...kept.item, costUsd: addUsd(kept.item.costUsd, item.item.costUsd) } };
    }
  }
  return out;
}

/** A refreshed first page on top of what is loaded: the fresh copy of an item wins, older pages stay. */
export function mergeFirstPage<T>(old: readonly T[], fresh: readonly T[], id: (item: T) => string): T[] {
  const ids = new Set(fresh.map(id));
  return [...fresh, ...old.filter((item) => !ids.has(id(item)))];
}
export const fromDecisions = (records: readonly DecisionRecord[]): FeedItem[] =>
  records.map((record) => ({ key: `d:${record.id}`, at: record.at, source: "decisions", record }));
export const fromReminders = (lines: readonly HistoryLine[]): FeedItem[] =>
  lines.map((line, i) => ({ key: `r:${line.at}-${line.id}-${i}`, at: line.at, source: "reminders", line }));
/** Answers without a time are left out; they still show in the Answers view. */
export const fromAnswers = (rows: readonly AnswerRow[]): FeedItem[] =>
  rows.flatMap((answer) => (answer.at ? [{ key: `a:${answer.kind}:${answer.id}`, at: answer.at, source: "answers" as const, answer }] : []));

const time = (at: string) => Date.parse(at) || 0;

/**
 * The items safe to show, newest first, and the sources whose oldest loaded item sets the floor (load those to see more).
 * The floor is the newest "oldest loaded at" among shown sources that are not done; a source with nothing loaded yet holds everything back.
 */
export function mergeFeed(s: Partial<Record<FeedSource, SourceState>>, shown: readonly FeedSource[]): { items: FeedItem[]; more: FeedSource[] } {
  const live = shown.filter((id) => !s[id]?.error);
  const oldest = new Map<FeedSource, number>();
  for (const id of live) {
    const st = s[id];
    if (st?.done) continue;
    const first = st?.items.length ? Math.min(...st.items.map((i) => time(i.at))) : Infinity;
    if (first === Infinity) return { items: [], more: [id] };
    oldest.set(id, first);
  }
  const floor = oldest.size ? Math.max(...oldest.values()) : -Infinity;
  const more = [...oldest].filter(([, t]) => t === floor).map(([id]) => id);
  const seen = new Set<string>();
  const items = live.flatMap((id) => s[id]?.items ?? [])
    .filter((i) => time(i.at) >= floor && !seen.has(i.key) && !!seen.add(i.key))
    .sort((a, b) => time(b.at) - time(a.at));
  return { items, more };
}

/** The feed cut into local days with "Today" / "Yesterday" / date labels. */
export function daySections(items: readonly FeedItem[], now: number): { key: string; label: string; items: FeedItem[] }[] {
  const days: { key: string; label: string; items: FeedItem[] }[] = [];
  for (const item of items) {
    const key = dayKey(item.at);
    if (days.at(-1)?.key !== key) days.push({ key, label: dayLabel(item.at, now), items: [] });
    days.at(-1)!.items.push(item);
  }
  return days;
}
