import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { RemindersView, remindersMeta, UPCOMING_SHOWN } from "../src/web/components/workspace.dock.reminders.tsx";
import type { Reminder } from "../src/web/lib/reminders.client.ts";
import { DOCK_CARD_IDS, DOCK_CARD_TITLES } from "../src/web/lib/workspace.layout.ts";

// test-only fixtures
const NOW = Date.parse("2026-12-19T10:00:00.000Z");
const rem = (id: string, due: string, over: Partial<Reminder> = {}): Reminder => ({
  id, text: `Reminder ${id}`, due, scope: "global", author: "owner", status: "open", createdAt: "2026-12-18T10:00:00.000Z", updatedAt: "2026-12-18T10:00:00.000Z", ...over,
});
const view = (due: Reminder[], upcoming: Reminder[]) =>
  renderToStaticMarkup(createElement(RemindersView, { due, upcoming, now: NOW, busy: false, onDone: () => {}, onSnooze: () => {} }));
/** Visible text only. */
const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");

describe("the Reminders widget", () => {
  test("joins the registry right after Work, titled Reminders", () => {
    expect(DOCK_CARD_IDS.indexOf("reminders")).toBe(DOCK_CARD_IDS.indexOf("work") + 1);
    expect(DOCK_CARD_TITLES.reminders).toBe("Reminders");
  });
  test("the header counts due and upcoming, and leaves a zero part out", () => {
    expect(remindersMeta(1, 3)).toBe("1 due · 3 upcoming");
    expect(remindersMeta(0, 3)).toBe("3 upcoming");
    expect(remindersMeta(2, 0)).toBe("2 due");
    expect(remindersMeta(0, 0)).toBe("");
  });
  test("no reminders says how to add one", () => {
    expect(text(view([], []))).toContain("No reminders. Add one above.");
  });
  test("due ones come first, then only the next few upcoming, with a link to the rest", () => {
    const due = [rem("r1", "2026-12-19T09:00:00.000Z", { text: "Call the bank" })];
    const upcoming = [1, 2, 3, 4, 5].map((h) => rem(`r${h + 1}`, `2026-12-19T1${h}:00:00.000Z`));
    const out = view(due, upcoming);
    expect(out.indexOf("Call the bank")).toBeLessThan(out.indexOf("Reminder r2"));
    expect(out).toContain(`Reminder r${UPCOMING_SHOWN + 1}`);
    expect(out).not.toContain(`Reminder r${UPCOMING_SHOWN + 2}`);
    expect(text(out)).toContain(`See ${upcoming.length - UPCOMING_SHOWN} more on the Reminders page`);
    expect(out).toContain("Mark done: Call the bank");
    expect(out).toContain("Snooze: Call the bank");
    expect(out).not.toContain("data-reminder=\"r1\">r1"); // the id is never shown as text
  });
  test("a 200-character reminder wraps to 2 lines with the full text on hover, and its row may shrink", () => {
    const long = "Renew the domain and tell the team ".repeat(7).slice(0, 200);
    const out = view([rem("r1", "2026-12-19T09:00:00.000Z", { text: long })], []);
    expect(out).toContain(`title="${long}"`);
    expect(out).toMatch(/class="line-clamp-2 text-sm break-words" title=/);
    expect(out).toMatch(/<li[^>]*class="flex min-w-0/);
    expect(out).toContain("max-sm:size-11");
  });
});
