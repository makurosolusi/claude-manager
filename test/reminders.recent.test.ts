import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { EarlierTodayList, EXAMPLE_DRAFTS } from "../src/web/components/reminders.recent.tsx";
import { countdown, quickTimes, todayLines } from "../src/web/lib/reminders.recent.ts";
import { NEXT_SESSION, type HistoryLine, type Reminder } from "../src/reminders/reminder.types.ts";

// test-only fixtures, in local time so "today" does not depend on the machine's timezone
const at = (h: number, m = 0) => new Date(2026, 11, 19, h, m).toISOString();
const NOW = Date.parse(at(15));
const rem = (id: string, over: Partial<Reminder> = {}): Reminder =>
  ({ id, text: `text ${id}`, due: at(9), scope: "global", author: "owner", status: "open", createdAt: "", updatedAt: "", ...over });
const line = (op: HistoryLine["op"], id: string, when: string, after: Partial<Reminder> = {}): HistoryLine =>
  ({ at: when, by: "system", op, id, after: rem(id, after) });

describe("todayLines", () => {
  test("keeps today's due and done lines, one per reminder, newest first; done wins and keeps the Telegram tick", () => {
    const lines = todayLines([
      line("done", "r1", at(11), { status: "done" }),
      line("due", "r1", at(9)),
      line("due", "r2", at(14), { telegram: false }),
      line("add", "r3", at(13)),
      line("due", "r4", new Date(2026, 11, 18, 23, 0).toISOString()),
      line("due", "r5", at(12), { fromNextSession: true }),
    ], NOW);
    expect(lines.map((l) => [l.id, l.kind, l.telegram])).toEqual([["r2", "fired", false], ["r5", "fired", false], ["r1", "done", true]]);
    expect(lines[2]!.text).toBe("text r1");
  });
  test("nothing today is an empty list", () => expect(todayLines([], NOW)).toEqual([]));
});

describe("countdown", () => {
  test("seconds in the last hour, hours and minutes within a day, nothing past or further out", () => {
    expect(countdown(new Date(NOW + 45_000).toISOString(), NOW)).toBe("in 45s");
    expect(countdown(new Date(NOW + 12 * 60_000 + 5_000).toISOString(), NOW)).toBe("in 12m 05s");
    expect(countdown(new Date(NOW + 3 * 3_600_000 + 7 * 60_000).toISOString(), NOW)).toBe("in 3h 07m");
    expect(countdown(new Date(NOW - 1000).toISOString(), NOW)).toBeNull();
    expect(countdown(new Date(NOW + 25 * 3_600_000).toISOString(), NOW)).toBeNull();
    expect(countdown(NEXT_SESSION, NOW)).toBeNull();
  });
});

describe("quick times", () => {
  test("in 1 hour, tonight while the evening is ahead, then tomorrow 9:00", () => {
    expect(quickTimes(new Date(2026, 11, 19, 10)).map((p) => p.label)).toEqual(["In 1 hour", "Tonight", "Tomorrow 9:00"]);
    expect(quickTimes(new Date(2026, 11, 19, 20)).map((p) => p.label)).toEqual(["In 1 hour", "Tomorrow 9:00"]);
  });
  test("each example splits into text and a time phrase", () => {
    for (const d of EXAMPLE_DRAFTS) { expect(d.text.length).toBeGreaterThan(0); expect(d.when.length).toBeGreaterThan(0); }
  });
});

describe("Earlier today section", () => {
  const html = (linked?: boolean) => renderToStaticMarkup(createElement(EarlierTodayList, {
    lines: [{ id: "r1", text: "Call the bank", kind: "done", at: at(11), telegram: true }, { id: "r2", text: "Stretch", kind: "fired", at: at(14), telegram: false }], linked,
  }));
  test("a collapsible section with a count, Done and Reminded rows, and the Telegram tick where it was sent", () => {
    const out = html(true);
    expect(out).toContain("<details");
    expect(out).toContain("Earlier today");
    expect(out).toContain("aria-label=\"2 items\"");
    expect(out).toMatch(/data-recent="r1"[\s\S]*Done at[\s\S]*Sent to Telegram/);
    expect(out.match(/Sent to Telegram/g)?.length).toBe(1);
    expect(out).toContain("Reminded at");
  });
  test("no Telegram tick when no chat is linked; nothing at all when today is empty", () => {
    expect(html(false)).not.toContain("Sent to Telegram");
    expect(renderToStaticMarkup(createElement(EarlierTodayList, { lines: [] }))).toBe("");
  });
});
