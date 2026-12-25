import { describe, expect, test } from "bun:test";
import { AHEAD_DAYS, bandsOf, weekendsIn, windowOf, WINDOW_DAYS, xOf, type GanttUnit } from "../src/web/lib/gantt.scale.ts";
import { clampTableWidth, defaultTableWidth, tableKeyWidth, TABLE_DEFAULT_PX, TABLE_MIN_PX } from "../src/web/lib/gantt.table.width.ts";

const TZ = "Europe/Berlin";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const at = (iso: string) => Date.parse(iso);
const hours = (s: { from: number; to: number }) => (s.to - s.from) / HOUR;

describe("gantt scale", () => {
  test("pixels follow real time", () => {
    expect(xOf(DAY * 1.5, 0, "day")).toBe(144);
    expect(xOf(HOUR, 0, "hour")).toBe(60);
    expect(xOf(0, DAY, "month")).toBe(-8);
  });

  test("day bands over the Berlin spring change hold a 23 hour day", () => {
    const view = { from: at("2026-03-28T00:00:00+01:00"), to: at("2026-03-31T00:00:00+02:00") };
    const [months, weeks, days] = bandsOf(view, "day", TZ, "en-GB");
    expect(days!.map(hours)).toEqual([24, 23, 24]);
    expect(days!.map((d) => d.label)).toEqual(["Sat 28", "Sun 29", "Mon 30"]);
    expect(months!.map((m) => m.label)).toEqual(["March 2026"]);
    // Whole weeks, Monday first, also where they start before the view.
    expect(weeks!.map((w) => w.from)).toEqual([at("2026-03-23T00:00:00+01:00"), at("2026-03-30T00:00:00+02:00")]);
    expect(weeks![0]!.label).toContain("23");
    expect(weeks![0]!.label).toContain("29");
  });

  test("hour bands skip the spring hour and repeat the autumn one", () => {
    const labels = (from: string, to: string) => bandsOf({ from: at(from), to: at(to) }, "hour", TZ, "en-GB")[1]!.map((b) => b.label);
    expect(labels("2026-03-29T01:00:00+01:00", "2026-03-29T04:00:00+02:00")).toEqual(["01:00", "03:00"]);
    expect(labels("2026-10-25T01:30:00+02:00", "2026-10-25T03:00:00+01:00")).toEqual(["01:00", "02:00", "02:00"]);
  });

  test("week and month units have two rows", () => {
    const view = { from: at("2025-12-15T00:00:00+01:00"), to: at("2026-02-10T00:00:00+01:00") };
    expect(bandsOf(view, "week", TZ, "en-GB")[0]!.map((b) => b.label)).toEqual(["December 2025", "January 2026", "February 2026"]);
    const [years, months] = bandsOf(view, "month", TZ, "en-GB");
    expect(years!.map((b) => [b.from, b.label])).toEqual([[at("2025-01-01T00:00:00+01:00"), "2025"], [at("2026-01-01T00:00:00+01:00"), "2026"]]);
    expect(months!.map((b) => b.label)).toEqual(["Dec", "Jan", "Feb"]);
  });

  test("weekends run from Saturday to Monday, across a clock change too", () => {
    const view = { from: at("2026-03-29T12:00:00+02:00"), to: at("2026-04-05T00:00:00+02:00") };
    expect(weekendsIn(view, TZ)).toEqual([
      { from: at("2026-03-28T00:00:00+01:00"), to: at("2026-03-30T00:00:00+02:00") },
      { from: at("2026-04-04T00:00:00+02:00"), to: at("2026-04-06T00:00:00+02:00") },
    ]);
    expect(weekendsIn({ from: at("2026-03-30T00:00:00+02:00"), to: at("2026-04-04T00:00:00+02:00") }, TZ)).toEqual([]);
  });

  test("the window ends the room after now, holds `at`, and stays put while time passes", () => {
    const now = at("2026-12-25T10:20:00+01:00");
    const today = windowOf("day", null, now, TZ);
    expect(today).toEqual({ from: at("2026-10-30T00:00:00+01:00"), to: at("2026-12-29T00:00:00+01:00") });
    expect(windowOf("day", null, now + HOUR, TZ)).toEqual(today);
    // Recent moments keep the same end; old ones are in the middle.
    expect(windowOf("day", now - DAY, now, TZ)).toEqual(today);
    const old = at("2026-03-29T12:00:00+02:00");
    expect(windowOf("day", old, now, TZ)).toEqual({ from: at("2026-02-28T00:00:00+01:00"), to: at("2026-04-29T00:00:00+02:00") });
    expect(windowOf("hour", null, now, TZ)).toEqual({ from: at("2026-12-18T00:00:00+01:00"), to: at("2026-12-25T17:00:00+01:00") });
    for (const unit of ["hour", "day", "week", "month"] as GanttUnit[]) {
      const w = windowOf(unit, null, now, TZ);
      expect(w.to).toBeGreaterThanOrEqual(now + AHEAD_DAYS[unit] * DAY);
      expect((w.to - w.from) / DAY).toBeLessThanOrEqual(WINDOW_DAYS[unit] + 1);
    }
  });

  test("the undragged table grows with a wide box and leaves the calendar about half", () => {
    expect([0, 700, 1000].map(defaultTableWidth)).toEqual([TABLE_DEFAULT_PX, TABLE_DEFAULT_PX, TABLE_DEFAULT_PX]);
    expect([1200, 1600].map(defaultTableWidth)).toEqual([660, 880]);
  });

  test("the table width stays between the minimum and 70 % of the box", () => {
    expect(clampTableWidth(560, 1000)).toBe(560);
    expect(clampTableWidth(Infinity, 600)).toBe(420);
    expect(clampTableWidth(10, 1000)).toBe(TABLE_MIN_PX);
    expect(clampTableWidth(500, 100)).toBe(TABLE_MIN_PX);
    expect(clampTableWidth(NaN, 1000)).toBe(TABLE_DEFAULT_PX);
    expect([tableKeyWidth("ArrowLeft", 300), tableKeyWidth("Home", 300), tableKeyWidth("a", 300)]).toEqual([284, TABLE_MIN_PX, null]);
  });
});
