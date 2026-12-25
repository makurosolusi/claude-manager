import { expect, test } from "bun:test";
import { daySections, type FeedItem, fromAnswers, fromReminders, fromWork, groupProblems, mergeFeed, mergeFirstPage, type SourceState } from "../src/web/lib/activity.feed.ts";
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

test("equal problems become one row, the newest, with their times added up", () => {
  const problem = (id: string, h: number, text: string, times: number, where: "host" | "dashboard" = "host") => ({ kind: "problem" as const, id, at: T(h), where, text, times });
  const rows = groupProblems(fromWork([problem("a", 12, "run 41 failed", 2), problem("b", 11, "disk slow", 1), problem("c", 10, "run 7 failed", 3), problem("d", 9, "run 7 failed", 1, "dashboard")]));
  expect(rows.map((r) => r.source === "work" && r.item.kind === "problem" && [r.item.id, r.item.times])).toEqual([["a", 5], ["b", 1], ["d", 1]]);
});

test("failed background calls with one purpose and reason become one row; other calls stay", () => {
  const call = (id: string, state: "failed" | "ok", purpose: string, why?: string) => ({ kind: "model" as const, id, at: T(9), purpose, why, state, model: "m", costUsd: 0.5 });
  const rows = groupProblems(fromWork([
    call("a", "failed", "memory_update", "other"), call("b", "failed", "memory_update", "other"), call("c", "failed", "memory_update", "timeout"),
    call("d", "ok", "memory_update"), call("e", "ok", "memory_update"), call("f", "failed", "memory_update", "other"),
  ]));
  expect(rows.map((r) => r.source === "work" && r.item.kind === "model" && [r.item.id, r.times ?? 1, r.item.costUsd])).toEqual([["a", 3, 1.5], ["c", 1, 0.5], ["d", 1, 0.5], ["e", 1, 0.5]]);
});

test("answers without a time are left out", () => {
  const row = { id: "a", kind: "policy", at: undefined } as never;
  expect(fromAnswers([row, { id: "b", kind: "approval", at: T(9) } as never]).map((i) => i.key)).toEqual(["a:approval:b"]);
});

test("daySections cuts by local day with Today and Yesterday labels", () => {
  const now = new Date(2026, 11, 20, 15).getTime();
  const at = (d: number, h: number) => new Date(2026, 11, d, h).toISOString();
  const s = daySections(decisions(at(20, 14), at(20, 9), at(19, 20), at(10, 8)), now);
  expect(s.map((d) => [d.label, d.items.length])).toEqual([["Today", 2], ["Yesterday", 1], [s[2]!.label, 1]]);
  expect(s[2]!.label).not.toBe("Today");
});
