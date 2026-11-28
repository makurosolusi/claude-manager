import { expect, test } from "bun:test";
import { dayKey, dayLabel, fmtSpan, groupByDay } from "../src/web/lib/sessions.day.ts";

// Local-time constructors keep these assertions independent of the machine's timezone.
const local = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi);
const NOW = local(2026, 11, 28, 15, 0).getTime(); // Sat Nov 28 2026
const label = (d: Date) => dayLabel(dayKey(d.toISOString()), NOW);

test("day label: today, yesterday, weekday and date, other year", () => {
  expect(label(local(2026, 11, 28, 9))).toBe("Today");
  expect(label(local(2026, 11, 27, 22))).toBe("Yesterday");
  expect(label(local(2026, 11, 21, 12))).toBe("Sat, Nov 21");
  expect(label(local(2025, 11, 21, 12))).toBe("Fri, Nov 21, 2025");
});

test("short (phone) day label drops the weekday and shortens the year", () => {
  const short = (d: Date) => dayLabel(dayKey(d.toISOString()), NOW, true);
  expect([short(local(2026, 11, 28, 9)), short(local(2026, 11, 27, 9)), short(local(2026, 11, 21, 12)), short(local(2025, 11, 21, 12))]).toEqual(["Today", "Yesterday", "Nov 21", "Nov 21 '25"]);
  expect(dayLabel("none", NOW, true)).toBe("None");
  expect(groupByDay([{ last_ts: local(2026, 11, 21, 12).toISOString(), cost_usd: 1, unpriced: 0 }], NOW)[0]).toMatchObject({ label: "Sat, Nov 21", short: "Nov 21" });
});

test("day label follows local midnight, not 24h windows", () => {
  expect(label(local(2026, 11, 28, 0, 0))).toBe("Today");
  expect(label(local(2026, 11, 27, 23, 59))).toBe("Yesterday");
  expect(label(local(2026, 11, 26, 23, 59))).toBe("Thu, Nov 26");
  // Just after midnight "now": 23:59 the previous evening is yesterday, not today.
  const justAfter = local(2026, 11, 28, 0, 1).getTime();
  expect(dayLabel(dayKey(local(2026, 11, 27, 23, 59).toISOString()), justAfter)).toBe("Yesterday");
});

test("yesterday works across a month and year boundary", () => {
  const jan1 = local(2027, 1, 1, 10).getTime();
  expect(dayLabel(dayKey(local(2026, 12, 31, 20).toISOString()), jan1)).toBe("Yesterday");
});

test("missing or invalid timestamps fall into No activity", () => {
  expect(dayKey(null)).toBe("none");
  expect(dayKey("garbage")).toBe("none");
  expect(dayLabel("none", NOW)).toBe("No activity");
});

test("duration format", () => {
  const t = (ms: number) => fmtSpan("2026-01-01T00:00:00.000Z", new Date(Date.parse("2026-01-01T00:00:00.000Z") + ms).toISOString());
  expect(t(30_000)).toBe("<1m");
  expect(t(14 * 60_000)).toBe("14m");
  expect(t((2 * 60 + 14) * 60_000)).toBe("2h 14m");
  expect(t(2 * 3_600_000)).toBe("2h");
  expect(t(27 * 3_600_000)).toBe("1d 3h");
  expect(t(48 * 3_600_000)).toBe("2d");
  expect(fmtSpan(null, "2026-01-01T00:00:00.000Z")).toBe("—");
  expect(fmtSpan("2026-01-02T00:00:00.000Z", "2026-01-01T00:00:00.000Z")).toBe("<1m"); // clock skew clamps
});

test("groupByDay keeps newest-first order and sums cost per day", () => {
  const row = (d: Date, cost: number, unpriced = 0) => ({ last_ts: d.toISOString(), cost_usd: cost, unpriced });
  const groups = groupByDay([row(local(2026, 11, 28, 14), 1.5), row(local(2026, 11, 28, 9), 0.5, 2), row(local(2026, 11, 27, 18), 4)], NOW);
  expect(groups.map((g) => [g.label, g.rows.length, g.cost, g.unpriced])).toEqual([["Today", 2, 2, 2], ["Yesterday", 1, 4, 0]]);
});
