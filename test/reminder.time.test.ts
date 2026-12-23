import { describe, expect, test } from "bun:test";
import { parseDue, splitQuickAdd } from "../src/reminders/reminder.time.ts";

// Wednesday 2026-12-02 10:00 local
const NOW = new Date(2026, 11, 2, 10, 0, 0);
const local = (y: number, mo: number, d: number, h = 9, mi = 0) => new Date(y, mo - 1, d, h, mi).toISOString();

describe("parseDue", () => {
  const table: [string, string][] = [
    ["in 30m", new Date(NOW.getTime() + 30 * 60_000).toISOString()],
    ["in 2h", new Date(NOW.getTime() + 2 * 3_600_000).toISOString()],
    ["in 3d", local(2026, 12, 5, 10, 0)],
    ["today", local(2026, 12, 3)], // 09:00 has passed today: tomorrow's, like a bare 09:00
    ["today 6pm", local(2026, 12, 2, 18)],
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
    ["9am", local(2026, 12, 3, 9)],
    ["today 9am", local(2026, 12, 3, 9)],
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

describe("parseDue: the forms quick add and the snooze menu use", () => {
  const table: [string, string][] = [
    ["in 30 min", new Date(NOW.getTime() + 30 * 60_000).toISOString()],
    ["in 2 hours", new Date(NOW.getTime() + 2 * 3_600_000).toISOString()],
    ["in 1 day", local(2026, 12, 3, 10, 0)],
    ["tomorrow at 9am", local(2026, 12, 3, 9)],
    ["tomorrow noon", local(2026, 12, 3, 12)],
    ["9:30 pm", local(2026, 12, 2, 21, 30)],
    ["tonight", local(2026, 12, 2, 18)],
    ["this evening", local(2026, 12, 2, 18)],
    ["next mon", local(2026, 12, 7)],
    ["next wed", local(2026, 12, 9)], // never today, even when today's 09:00 is still ahead
    ["next thursday 14:00", local(2026, 12, 3, 14)],
    ["next week", local(2026, 12, 7)],
    ["next week 10:00", local(2026, 12, 7, 10)],
    ["next session", "next-session"],
  ];
  for (const [input, want] of table) test(input, () => expect(parseDue(input, NOW)).toBe(want));

  test("tonight after 18:00 is tomorrow evening; next week from a Monday is a week away, from a Sunday the next day", () => {
    expect(parseDue("tonight", new Date(2026, 11, 2, 19, 0))).toBe(local(2026, 12, 3, 18));
    expect(parseDue("next week", new Date(2026, 11, 7, 8, 0))).toBe(local(2026, 12, 14));
    expect(parseDue("next week", new Date(2026, 11, 6, 8, 0))).toBe(local(2026, 12, 7));
    expect(parseDue("next mon", new Date(2026, 11, 7, 8, 0))).toBe(local(2026, 12, 14)); // today is Monday: the one after
  });

  test("rejects half-forms", () => {
    for (const bad of ["next", "next year", "next tomorrow", "in 2 months", "tonight 9am", "next mon 25:00"]) expect(() => parseDue(bad, NOW)).toThrow(/accepted forms/);
  });
});

describe("parseDue refuses the past and the absurd", () => {
  test("an explicit date that has passed says so", () => {
    expect(() => parseDue("2026-12-01", NOW)).toThrow("2026-12-01 has already passed; pick a time ahead");
    expect(() => parseDue("2026-12-02 09:59", NOW)).toThrow(/already passed/);
    expect(parseDue("2026-12-02 10:01", NOW)).toBe(local(2026, 12, 2, 10, 1));
  });

  test("in N past the cap is a CliError, not an overflow", () => {
    expect(() => parseDue("in 99999999999999d", NOW)).toThrow(/more than 3650 days ahead/);
    expect(() => parseDue("in 9999999999 hours", NOW)).toThrow(/more than 3650 days ahead/);
    expect(() => parseDue("in 3651d", NOW)).toThrow(/more than 3650 days ahead/);
    expect(parseDue("in 3650d", NOW)).toBe(local(2036, 11, 29, 10, 0));
  });
});

describe("parseDue across timezones and DST", () => {
  // Deleting TZ does not bring the system zone back in Bun, so restore the zone this process started in by name.
  const home = process.env.TZ ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const inZone = (tz: string, fn: () => void) => { process.env.TZ = tz; try { fn(); } finally { process.env.TZ = home; } };

  test("New York spring forward: days keep the wall clock, hours keep the elapsed time", () => inZone("America/New_York", () => {
    const now = new Date(2026, 2, 7, 10, 0); // Sat 7 Mar 2026 10:00 EST; clocks jump at 02:00 on the 8th
    expect(now.toISOString()).toBe("2026-03-07T15:00:00.000Z");
    expect(parseDue("in 1d", now)).toBe("2026-03-08T14:00:00.000Z"); // 10:00 EDT
    expect(parseDue("in 24h", now)).toBe("2026-03-08T15:00:00.000Z"); // 11:00 EDT
    expect(parseDue("tomorrow 9am", now)).toBe("2026-03-08T13:00:00.000Z");
    expect(new Date(parseDue("tomorrow 2:30am", now)).getDate()).toBe(8); // a time that does not exist still lands that day
  }));

  test("New York fall back: tomorrow 9am is 09:00 local, not 08:00", () => inZone("America/New_York", () => {
    const now = new Date(2026, 9, 31, 20, 0); // Sat 31 Oct 2026 20:00 EDT; clocks fall back on 1 Nov
    expect(parseDue("tomorrow 9am", now)).toBe("2026-11-01T14:00:00.000Z");
    expect(parseDue("next mon", now)).toBe("2026-11-02T14:00:00.000Z");
  }));

  test("a zone ahead of UTC with no DST reads the local day, not the UTC one", () => inZone("Asia/Jakarta", () => {
    const now = new Date("2026-12-02T20:00:00.000Z"); // Thu 3 Dec 03:00 in Jakarta
    expect(parseDue("today 9am", now)).toBe("2026-12-03T02:00:00.000Z");
    expect(parseDue("tomorrow", now)).toBe("2026-12-04T02:00:00.000Z");
    expect(parseDue("fri", now)).toBe("2026-12-04T02:00:00.000Z");
  }));
});

describe("splitQuickAdd", () => {
  const cases: [string, string, string | null][] = [
    ["Call Bob tomorrow 9am", "Call Bob", local(2026, 12, 3, 9)],
    ["Call Bob at 5pm", "Call Bob", local(2026, 12, 2, 17)],
    ["Deploy on fri", "Deploy", local(2026, 12, 4)],
    ["buy ticket for sat", "buy ticket for", local(2026, 12, 5)],
    ["call Bob fri 9am", "call Bob", local(2026, 12, 4, 9)],
    ["Sun cream", "Sun cream", null], // a bare weekday that starts the text is a word
    ["Pack sun cream for the trip", "Pack sun cream for the trip", null],
    ["Clean the patio sun", "Clean the patio sun", null], // a trailing weekday with nothing introducing it
    ["Sat down with Bob tomorrow", "Sat down with Bob", local(2026, 12, 3)],
    ["Meet in the lobby", "Meet in the lobby", null],
    ["Check the build in 2h", "Check the build", new Date(NOW.getTime() + 2 * 3_600_000).toISOString()],
    ["Rotate keys next mon 9:30", "Rotate keys", local(2026, 12, 7, 9, 30)],
    ["Ask about the budget next session", "Ask about the budget", "next-session"],
    ["tomorrow 9am water the plants", "water the plants", local(2026, 12, 3, 9)],
    ["Renew the cert", "Renew the cert", null],
    ["tomorrow", "tomorrow", null], // a time alone is the text: nothing would be left
    ["Read chapter 9", "Read chapter 9", null], // a bare number is not a time
  ];
  for (const [input, text, due] of cases) test(input, () => expect(splitQuickAdd(input, NOW)).toMatchObject({ text, due }));

  test("keeps the phrase it read, as typed", () => {
    expect(splitQuickAdd("Ship   it  Tomorrow at 9am", NOW)).toEqual({ text: "Ship it", due: local(2026, 12, 3, 9), phrase: "Tomorrow at 9am" });
  });
});
