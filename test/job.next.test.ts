import { describe, expect, test } from "bun:test";
import { nextDue, nextLoopDue, validTimeZone } from "../src/jobs/job.next.ts";

const iso = (d: Date) => d.toISOString();

describe("nextDue every", () => {
  test("60 minutes from 10:05 is 11:05", () => {
    expect(iso(nextDue({ every: 60, tz: "UTC" }, new Date("2026-12-02T10:05:00Z")))).toBe("2026-12-02T11:05:00.000Z");
  });
});

describe("nextDue daily at", () => {
  const weekdays = { at: "08:00", days: [1, 2, 3, 4, 5], tz: "Asia/Jakarta" };

  test("Friday 09:00 with mon-fri goes to Monday 08:00 in Asia/Jakarta", () => {
    const friday9 = new Date("2026-12-04T02:00:00Z"); // 09:00 in Jakarta (UTC+7)
    expect(iso(nextDue(weekdays, friday9))).toBe("2026-12-07T01:00:00.000Z"); // Monday 08:00 Jakarta
  });

  test("before the time today it fires today; at the exact time it moves on", () => {
    expect(iso(nextDue(weekdays, new Date("2026-12-02T00:00:00Z")))).toBe("2026-12-02T01:00:00.000Z"); // Wed 07:00 Jakarta
    expect(iso(nextDue(weekdays, new Date("2026-12-02T01:00:00Z")))).toBe("2026-12-03T01:00:00.000Z");
  });

  test("no days means every day", () => {
    expect(iso(nextDue({ at: "08:00", tz: "UTC" }, new Date("2026-12-05T09:00:00Z")))).toBe("2026-12-06T08:00:00.000Z");
  });

  test("the local date, not the UTC date, picks the day", () => {
    // 2026-12-02 20:00 UTC is already Thursday 03:00 in Jakarta, so Thursday's 08:00 is next.
    expect(iso(nextDue({ at: "08:00", days: [4], tz: "Asia/Jakarta" }, new Date("2026-12-02T20:00:00Z")))).toBe("2026-12-03T01:00:00.000Z");
  });

  test("Europe/Berlin keeps 08:00 local across the March DST change", () => {
    const berlin = { at: "08:00", tz: "Europe/Berlin" };
    expect(iso(nextDue(berlin, new Date("2026-03-27T12:00:00Z")))).toBe("2026-03-28T07:00:00.000Z"); // CET, UTC+1
    expect(iso(nextDue(berlin, new Date("2026-03-28T12:00:00Z")))).toBe("2026-03-29T06:00:00.000Z"); // CEST, UTC+2
  });

  test("a time inside the DST gap lands just after it", () => {
    // 02:30 does not exist on 2026-03-29 in Berlin (02:00 jumps to 03:00).
    expect(iso(nextDue({ at: "02:30", tz: "Europe/Berlin" }, new Date("2026-03-28T12:00:00Z")))).toBe("2026-03-29T01:30:00.000Z"); // reads 03:30 CEST
  });

  test("a bad schedule throws", () => {
    expect(() => nextDue({ at: "25:00", tz: "UTC" }, new Date())).toThrow(/HH:MM/);
    expect(() => nextDue({ at: "08:00", days: [9], tz: "UTC" }, new Date())).toThrow(/never fires/);
  });
});

describe("nextDue with more, monthDay and on", () => {
  const next = (s: Parameters<typeof nextDue>[0], from: string) => iso(nextDue(s, new Date(from)));
  const twice = { at: "07:00", more: ["17:00"], tz: "UTC" };

  test("the next of the day's times, then the next day", () => {
    expect(next(twice, "2026-12-27T07:00:01Z")).toBe("2026-12-27T17:00:00.000Z");
    expect(next(twice, "2026-12-27T17:00:01Z")).toBe("2026-12-28T07:00:00.000Z");
  });

  test("monthDay is clamped to the month's last day", () => {
    const last = { at: "07:00", monthDay: 31, tz: "UTC" };
    expect(next(last, "2027-02-01T00:00:00Z")).toBe("2027-02-28T07:00:00.000Z");
    expect(next(last, "2028-02-01T00:00:00Z")).toBe("2028-02-29T07:00:00.000Z");
    expect(next(last, "2026-12-31T07:00:00Z")).toBe("2027-01-31T07:00:00.000Z");
    expect(next({ at: "07:00", monthDay: 1, tz: "UTC" }, "2026-12-01T07:00:01Z")).toBe("2027-01-01T07:00:00.000Z");
  });

  test("on is one instant, also once passed", () => {
    const one = { at: "09:00", on: "2026-12-28", tz: "Asia/Jakarta" };
    expect(next(one, "2026-12-01T00:00:00Z")).toBe("2026-12-28T02:00:00.000Z");
    expect(next(one, "2027-03-01T00:00:00Z")).toBe("2026-12-28T02:00:00.000Z");
  });

  test("a time in the DST gap lands after it and runs once", () => {
    // Berlin 2026-03-29: 02:30 does not exist and lands on 03:30, where `more` has a time too.
    const s = { at: "01:00", more: ["02:30", "03:30"], tz: "Europe/Berlin" };
    expect(next(s, "2026-03-29T00:00:00Z")).toBe("2026-03-29T01:30:00.000Z");
    expect(next(s, "2026-03-29T01:30:00Z")).toBe("2026-03-29T23:00:00.000Z");
  });
});

test("loop gap and zone check", () => {
  expect(iso(nextLoopDue(new Date("2026-12-02T10:00:00Z"), 5))).toBe("2026-12-02T10:05:00.000Z");
  expect(validTimeZone("Asia/Jakarta")).toBe(true);
  expect(validTimeZone("Mars/Base")).toBe(false);
});
