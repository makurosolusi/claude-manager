import { expect, test } from "bun:test";
import { daySections, type FeedItem, foldDays, fromAnswers, fromReminders, fromWork, mergeFeed,mergeFirstPage, type SourceState } from "../src/web/lib/activity.feed.ts";
import type { HistoryLine } from "../src/web/lib/reminders.client.ts";

const line = (at: string, id = "r1"): HistoryLine => ({ at, by: "owner", op: "add", id });
const rem = (...ats: string[]): FeedItem[] => fromReminders(ats.map((a, i) => line(a, `r${i}`)));
const st = (items: FeedItem[], done: boolean, error?: string): SourceState => ({ items, done, error });
const keys = (items: FeedItem[]) => items.map((i) => i.at);

const T = (h: number) => `2026-12-20T${String(h).padStart(2, "0")}:00:00.000Z`;
const decisions = (...ats: string[]): FeedItem[] => ats.map((at) => ({ key: `d:${at}`, at, source: "decisions", record: {} as never }));

test("the floor holds back items older than the oldest loaded item of a source that has more", () => {
  const r = mergeFeed({ reminders: st(rem(T(10), T(9)), false), decisions: st(decisions(T(12), T(8)), false) }, ["reminders", "decisions"]);
  expect(keys(r.items)).toEqual([T(12), T(10), T(9)]);
  expect(r.more).toEqual(["reminders"]);
});

test("a source that is done releases everything it loaded", () => {
  const r = mergeFeed({ reminders: st(rem(T(10), T(9)), true), decisions: st(decisions(T(12), T(8)), true) }, ["reminders", "decisions"]);
  expect(keys(r.items)).toEqual([T(12), T(10), T(9), T(8)]);
  expect(r.more).toEqual([]);
});

test("a source with nothing loaded yet holds the whole feed back", () => {
  const r = mergeFeed({ decisions: st(decisions(T(12)), true) }, ["decisions", "reminders"]);
  expect(r.items).toEqual([]);
  expect(r.more).toEqual(["reminders"]);
});

test("a failing source is left out and does not hold the rest back", () => {
  const r = mergeFeed({ reminders: st(rem(T(10)), true, "boom"), decisions: st(decisions(T(12), T(8)), true) }, ["reminders", "decisions"]);
  expect(keys(r.items)).toEqual([T(12), T(8)]);
  expect(r.more).toEqual([]);
});

test("only shown sources count, and duplicate keys appear once", () => {
  const d = decisions(T(12));
  const r = mergeFeed({ decisions: st([...d, ...d], true), reminders: st(rem(T(11)), false) }, ["decisions"]);
  expect(r.items).toHaveLength(1);
});

test("work rows sort into the feed by last activity, and a refreshed first page keeps the older ones", () => {
  const work = fromWork([{ kind: "problem", id: "p", at: T(11), where: "host", text: "x", times: 1 }]);
  const r = mergeFeed({ work: st(work, true), decisions: st(decisions(T(12), T(8)), true) }, ["work", "decisions"]);
  expect(keys(r.items)).toEqual([T(12), T(11), T(8)]);
  const id = (x: { id: string; v: number }) => x.id;
  expect(mergeFirstPage([{ id: "a", v: 1 }, { id: "b", v: 1 }], [{ id: "c", v: 2 }, { id: "a", v: 2 }], id)).toEqual([{ id: "c", v: 2 }, { id: "a", v: 2 }, { id: "b", v: 1 }]);
});

const NOW = Date.parse(T(13));
const problem = (id: string, h: number, text: string, times: number, where: "host" | "dashboard" = "host") => ({ kind: "problem" as const, id, at: T(h), where, text, times });
const chat = (id: string, h: number, over: { title?: string; costUsd?: number | null; sessionId?: string } = {}) => ({
  kind: "work" as const, id, at: T(h), firstAt: T(h), day: "2026-12-20", sessionId: "s", who: "main", title: "Fix the cart", project: "api",
  counts: { commands: 1, files: 0, web: 0, helpers: 0, other: 0 }, costUsd: 0.5, ...over,
});
const ids = (items: FeedItem[]) => items.map((i) => i.key);

test("equal problems become one row in the newest one's place, with their times added up", () => {
  const rows = foldDays(fromWork([problem("a", 12, "run 41 failed", 2), problem("b", 11, "disk slow", 1), problem("c", 10, "run 7 failed", 3), problem("d", 9, "run 7 failed", 1, "dashboard")]), NOW);
  expect(rows.map((r) => [ids(r.items), r.times])).toEqual([[["w:a", "w:c"], 5], [["w:b"], 1], [["w:d"], 1]]);
});

test("the same chat folds although not next to itself, adding cost and keeping the newest time", () => {
  const rows = foldDays(fromWork([chat("a", 12), chat("b", 11, { title: "Other" }), chat("c", 10, { sessionId: "resumed" })]), NOW);
  expect(rows.map((r) => [ids(r.items), r.times, r.costUsd, r.at])).toEqual([[["w:a", "w:c"], 2, 1, T(12)], [["w:b"], 1, 0.5, T(11)]]);
});

test("a row keeps its key when newer events join it or older pages arrive, and moves up", () => {
  const before = foldDays(fromWork([chat("b", 11, { title: "Other" }), chat("c", 10)]), NOW);
  const after = foldDays(fromWork([chat("a", 12), chat("b", 11, { title: "Other" }), chat("c", 10), chat("d", 9)]), NOW);
  expect(after[0]!.key).toBe(before[1]!.key);
  expect(after[1]!.key).toBe(before[0]!.key);
  expect(after[0]!.times).toBe(3);
});

test("equal events of different days stay apart", () => {
  const yesterday = { ...chat("y", 9), at: "2026-12-18T09:00:00.000Z" };
  expect(foldDays(fromWork([chat("a", 12), yesterday]), NOW)).toHaveLength(2);
});

test("background calls fold by purpose, state and reason", () => {
  const call = (id: string, state: "failed" | "ok", why?: string) => ({ kind: "model" as const, id, at: T(9), purpose: "memory_update", why, state, model: "m", costUsd: 0.5 });
  const rows = foldDays(fromWork([call("a", "failed", "other"), call("b", "failed", "other"), call("c", "failed", "timeout"), call("d", "ok"), call("e", "ok")]), NOW);
  expect(rows.map((r) => [ids(r.items), r.costUsd])).toEqual([[["w:a", "w:b"], 1], [["w:c"], 0.5], [["w:d", "w:e"], 1]]);
});

test("answers without a time are left out", () => {
  const row = { id: "a", kind: "policy", at: undefined } as never;
  expect(fromAnswers([row, { id: "b", kind: "approval", at: T(9) } as never]).map((i) => i.key)).toEqual(["a:approval:b"]);
  // The Answers view keeps them, under their own heading.
  expect(daySections(fromAnswers([row], true), Date.parse(T(9))).map((d) => d.label)).toEqual(["Time unknown"]);
});

test("daySections cuts by local day with Today and Yesterday labels", () => {
  const now = new Date(2026, 11, 20, 15).getTime();
  const at = (d: number, h: number) => new Date(2026, 11, d, h).toISOString();
  const s = daySections(decisions(at(20, 14), at(20, 9), at(19, 20), at(10, 8)), now);
  expect(s.map((d) => [d.label, d.items.length])).toEqual([["Today", 2], ["Yesterday", 1], [s[2]!.label, 1]]);
  expect(s[2]!.label).not.toBe("Today");
});
