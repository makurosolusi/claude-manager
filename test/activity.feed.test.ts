import { expect, test } from "bun:test";
import { daySections, FEED_SOURCES, type FeedItem, fromAnswers, fromReminders, fromWork, mergeFeed, mergeFirstPage, shownSources, type SourceState, toggleShown } from "../src/web/lib/activity.feed.ts";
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

test("answers without a time are left out", () => {
  const row = { id: "a", kind: "policy", at: undefined } as never;
  expect(fromAnswers([row, { id: "b", kind: "approval", at: T(9) } as never]).map((i) => i.key)).toEqual(["a:approval:b"]);
});

test("?show= picks sources in a fixed order; missing, invalid or empty means all", () => {
  const all = [...FEED_SOURCES];
  expect(shownSources(new URLSearchParams("show=reminders,notices"))).toEqual(["notices", "reminders"]);
  expect(shownSources(new URLSearchParams(""))).toEqual(all);
  expect(shownSources(new URLSearchParams("show="))).toEqual(all);
  expect(shownSources(new URLSearchParams("show=nope"))).toEqual(all);
});

test("daySections cuts by local day with Today and Yesterday labels", () => {
  const now = new Date(2026, 11, 20, 15).getTime();
  const at = (d: number, h: number) => new Date(2026, 11, d, h).toISOString();
  const s = daySections(decisions(at(20, 14), at(20, 9), at(19, 20), at(10, 8)), now);
  expect(s.map((d) => [d.label, d.items.length])).toEqual([["Today", 2], ["Yesterday", 1], [s[2]!.label, 1]]);
  expect(s[2]!.label).not.toBe("Today");
});

test("a chip click from all narrows to that source, then toggles sources in and out, and none left returns to all", () => {
  expect(toggleShown([...FEED_SOURCES], "decisions")).toBe("decisions");
  expect(toggleShown(["decisions"], "answers")).toBe("decisions,answers");
  expect(toggleShown(["decisions", "answers"], "decisions")).toBe("answers");
  expect(toggleShown(["decisions"], "decisions")).toBeUndefined();
  expect(toggleShown(["work", "notices", "decisions", "answers"], "reminders")).toBeUndefined();
});
