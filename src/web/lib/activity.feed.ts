import type { AuditRow } from "../../server/policy.types.ts";
import type { WindowGap } from "../../server/windows.api.ts";
import type { WorkItem } from "../../work/work.types.ts";
import { words } from "../../lang/lang.ts";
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
  | { source: "work"; item: WorkItem } | { source: "notices"; group: NoticeGroup } | { source: "notices"; gap: WindowGap } | { source: "decisions"; record: DecisionRecord }
  | { source: "answers"; answer: AnswerRow } | { source: "reminders"; line: HistoryLine });
/** What a source has loaded so far; `done` = nothing older is left; `error` = it failed (counts as done, its items are left out). */
export interface SourceState { items: FeedItem[]; done: boolean; error?: string; /** It failed because the host is stopped. */ hostDown?: boolean }

/** Audit rows (newest first, de-duplicated by id when pages drift) as grouped notices. */
export function fromAudit(rows: readonly AuditRow[]): FeedItem[] {
  const seen = new Set<string>();
  const unique = rows.filter((r) => !seen.has(r.id) && !!seen.add(r.id));
  return groupNotices(unique).map((group) => ({ key: `n:${group.row.id}`, at: group.row.ts, source: "notices", group }));
}
export const fromGaps = (gaps: readonly WindowGap[]): FeedItem[] => gaps.map((gap) => ({ key: `g:${gap.from}`, at: gap.to, source: "notices", gap }));
/**
 * Windows gaps show among the notices. They arrive all at once while audit rows page, so one older than the oldest
 * loaded row waits for its page: else it would raise the floor of the whole feed.
 */
export function withGaps(notices: FeedItem[], gaps: readonly WindowGap[], done: boolean): FeedItem[] {
  const oldest = done ? -Infinity : Math.min(...notices.map((i) => time(i.at)));
  return [...notices, ...fromGaps(noWindowGaps(gaps).filter((g) => time(g.to) >= oldest))];
}
export const fromWork = (items: readonly WorkItem[]): FeedItem[] => items.map((item) => ({ key: `w:${item.id}`, at: item.at, source: "work", item }));
/** The same problem with another number, id or time (the rule of src/work/work.problems.ts, which the web bundle cannot import). */
const problemKey = (p: Extract<WorkItem, { kind: "problem" }>) => `${p.where}:${p.text.replace(/[\w-]*\d[\w-]*/g, "#")}`;

/**
 * What makes two events of one day the same to a reader: the same chat, problem, reminder and so on; undefined = always its own row.
 * Never built from a row's own id, so a fold keeps its identity when newer events join it or older pages arrive.
 */
export function foldKey(i: FeedItem): string | undefined {
  switch (i.source) {
    case "work": {
      const w = i.item;
      if (w.kind === "problem") return `p:${problemKey(w)}`;
      if (w.kind === "model") return JSON.stringify(["m", w.purpose, w.state, w.why]);
      // A resumed chat gets a new session id but keeps its title.
      return JSON.stringify(["w", w.who, !!w.agentId, w.managerId, w.project, w.title || [w.sessionId, w.agentId]]);
    }
    case "notices": {
      if ("gap" in i) return undefined;
      const r = i.group.row;
      return JSON.stringify(["n", r.role, r.decision, r.rule, r.cap, r.session_id, r.detail?.agent, r.detail?.target, r.detail?.command, r.detail?.tool]);
    }
    case "decisions": { const d = i.record; return JSON.stringify(["d", d.worker, d.managerId, d.decision, d.summary, d.project]); }
    case "answers": { const a = i.answer; return JSON.stringify(["a", a.who.name, a.managerId, a.what, a.answer, a.scope, a.decidedBy]); }
    case "reminders": return `r:${i.line.id}`;
  }
}

/** How often the event behind an item happened: a source may have counted equal ones already. */
const timesOf = (i: FeedItem): number =>
  i.source === "notices" && "group" in i ? i.group.count : i.source === "work" && i.item.kind === "problem" ? i.item.times : 1;
const costOf = (i: FeedItem): number | null => (i.source === "work" && i.item.kind !== "problem" ? i.item.costUsd : null);
const addUsd = (a: number | null, b: number | null) => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));

/** One row of the digest: an event, or all equal events of one day; `items` newest first. */
export interface FeedRow { key: string; day: string; dayLabel: string; at: string; items: FeedItem[]; times: number; costUsd: number | null }

/** `items` (newest first) as rows: cut into local days, equal events of a day folded into the newest one's place. */
export function foldDays(items: readonly FeedItem[], now: number): FeedRow[] {
  return daySections(items, now).flatMap((day) => {
    const rows = new Map<string, FeedRow>();
    for (const item of day.items) {
      const key = `${day.key}|${foldKey(item) ?? item.key}`;
      const row = rows.get(key);
      if (!row) rows.set(key, { key, day: day.key, dayLabel: day.label, at: item.at, items: [item], times: timesOf(item), costUsd: costOf(item) });
      else {
        row.items.push(item);
        row.times += timesOf(item);
        row.costUsd = addUsd(row.costUsd, costOf(item));
      }
    }
    return [...rows.values()];
  });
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
/** Answers without a time are left out of the mixed feed; the Answers view asks for them `undated`, under "Time unknown". */
export const fromAnswers = (rows: readonly AnswerRow[], undated = false): FeedItem[] =>
  rows.flatMap((answer) => (answer.at || undated ? [{ key: `a:${answer.kind}:${answer.id}`, at: answer.at ?? "", source: "answers" as const, answer }] : []));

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

const UNDATED = words({ label: "Time unknown" }, { label: "Waktu tidak diketahui" });

/** The feed cut into local days with "Today" / "Yesterday" / date labels. */
export function daySections(items: readonly FeedItem[], now: number): { key: string; label: string; items: FeedItem[] }[] {
  const days: { key: string; label: string; items: FeedItem[] }[] = [];
  for (const item of items) {
    const key = item.at ? dayKey(item.at) : "";
    if (days.at(-1)?.key !== key) days.push({ key, label: item.at ? dayLabel(item.at, now) : UNDATED().label, items: [] });
    days.at(-1)!.items.push(item);
  }
  return days;
}
