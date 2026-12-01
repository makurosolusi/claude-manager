import { describe, expect, test } from "bun:test";
import { parseDue } from "../src/reminders/reminder.time.ts";

// Wednesday 2026-12-02 10:00 local
const NOW = new Date(2026, 11, 2, 10, 0, 0);
const local = (y: number, mo: number, d: number, h = 9, mi = 0) => new Date(y, mo - 1, d, h, mi).toISOString();

describe("parseDue", () => {
  const table: [string, string][] = [
    ["in 30m", new Date(NOW.getTime() + 30 * 60_000).toISOString()],
    ["in 2h", new Date(NOW.getTime() + 2 * 3_600_000).toISOString()],
    ["in 3d", local(2026, 12, 5, 10, 0)],
    ["today", local(2026, 12, 2)],
    ["today 9:30pm", local(2026, 12, 2, 21, 30)],
    ["tomorrow", local(2026, 12, 3)],
    ["Tomorrow 9am", local(2026, 12, 3, 9)],
    ["tomorrow 21:00", local(2026, 12, 3, 21)],
    ["fri", local(2026, 12, 4)],
    ["mon 8:15", local(2026, 12, 7, 8, 15)],
    ["wed", local(2026, 12, 9)], // today 09:00 already passed: next week
    ["wed 18:00", local(2026, 12, 2, 18)], // later today
    ["sunday 12am", local(2026, 12, 6, 0)],
    ["18:00", local(2026, 12, 2, 18)],
    ["08:00", local(2026, 12, 3, 8)], // already passed: tomorrow
    ["2027-01-15", local(2027, 1, 15)],
    ["2027-01-15 14:05", local(2027, 1, 15, 14, 5)],
    ["next-session", "next-session"],
  ];
  for (const [input, want] of table) test(input, () => expect(parseDue(input, NOW)).toBe(want));

  test("rejects anything else with the accepted forms", () => {
    for (const bad of ["", "soon", "in 5", "in 5w", "tomorrow 25:00", "tomorrow 9", "monkey", "2026-02-30", "2026-13-01", "13pm", "25:61"]) {
      expect(() => parseDue(bad, NOW)).toThrow(/accepted forms: in 30m/);
    }
  });
});
