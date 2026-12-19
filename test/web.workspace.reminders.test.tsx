import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { readWhen, ReminderAddForm, RemindersFloatList } from "../src/web/components/reminders.float.list.tsx";
import { quickBody } from "../src/web/lib/reminder.form.model.ts";
import { remindersLabel } from "../src/web/components/reminders.float.tsx";
import { notesLabel } from "../src/web/components/notes.float.tsx";
import { panelsLabel } from "../src/web/components/workspace.floats.tsx";
import { TriggerBadge } from "../src/web/components/workspace.float.shell.tsx";
import { altShiftLabel, badgeText, changedSince, isAltShift, markSeen, readSeen, remindersInOrder } from "../src/web/lib/workspace.floats.ts";
import { NEXT_SESSION, type Reminder } from "../src/reminders/reminder.types.ts";

const NOW = Date.parse("2026-12-19T10:00:00Z"); // test-only clock
const rem = (id: string, due: string, status: Reminder["status"] = "open"): Reminder =>
  ({ id, text: `text ${id}`, due, scope: "global", author: "owner", status, createdAt: "", updatedAt: "" });
const mem = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) }; };
const noop = () => {};

describe("reminders panel order", () => {
  test("due first (oldest first), then upcoming by time, next-session last; done and deleted left out", () => {
    const rows = [
      rem("r1", "2026-12-20T09:00:00Z"), rem("r2", NEXT_SESSION), rem("r3", "2026-12-19T08:00:00Z"),
      rem("r4", "2026-12-18T08:00:00Z", "snoozed"), rem("r5", "2026-12-18T07:00:00Z", "done"), rem("r6", "2026-12-18T07:00:00Z", "deleted"),
    ];
    const { due, upcoming } = remindersInOrder(rows, NOW);
    expect(due.map((r) => r.id)).toEqual(["r4", "r3"]);
    expect(upcoming.map((r) => r.id)).toEqual(["r1", "r2"]);
  });
});

describe("reminder add: the time is read like `remind add --at`", () => {
  test("empty means the next session", () => expect(readWhen("  ", new Date(NOW))).toEqual({ due: NEXT_SESSION }));
  test("a relative time becomes an ISO time", () => {
    const r = readWhen("in 2h", new Date(NOW));
    expect("due" in r && Date.parse(r.due) - NOW).toBe(2 * 3_600_000);
  });
  test("an unreadable time says which forms work", () => {
    const r = readWhen("someday maybe", new Date(NOW));
    expect("error" in r && r.error).toContain("accepted forms");
  });
});

describe("reminders list render", () => {
  test("groups Due and Upcoming with Mark done and Snooze on each", () => {
    const html = renderToStaticMarkup(<RemindersFloatList due={[rem("r3", "2026-12-19T08:00:00Z")]} upcoming={[rem("r1", "2026-12-20T09:00:00Z")]} now={NOW} busy={false} onDone={noop} onSnooze={noop} />);
    expect(html).toContain("Due · 1");
    expect(html).toContain("Upcoming · 1");
    expect(html).toContain("Mark done: text r3");
    expect(html).toContain("Snooze: text r1");
    expect(html.indexOf("text r3")).toBeLessThan(html.indexOf("text r1"));
  });
  test("the add form has Send to Telegram ticked; Telegram not linked shows only when no chat is paired", () => {
    const form = (linked?: boolean) => renderToStaticMarkup(<ReminderAddForm onAdd={async () => true} busy={false} linked={linked} />);
    expect(form()).toMatch(/<input type="checkbox"[^>]*checked=""[^>]*\/>Send to Telegram when due/);
    expect(form(false)).toContain("Telegram not linked");
    expect(form(true)).not.toContain("Telegram not linked");
    expect(form()).not.toContain("Telegram not linked");
    expect(quickBody("x", "2026-12-20T09:00:00Z", undefined, false)).toEqual({ text: "x", at: "2026-12-20T09:00:00Z", global: true, telegram: false });
    expect(quickBody("x", NEXT_SESSION)).toEqual({ text: "x", nextSession: true, global: true });
  });
  test("says so when nothing is open", () => {
    expect(renderToStaticMarkup(<RemindersFloatList due={[]} upcoming={[]} now={NOW} busy={false} onDone={noop} onSnooze={noop} />)).toContain("No open reminders.");
  });
});

describe("trigger badges", () => {
  test("a count shows, 9+ past 9, nothing at zero", () => {
    expect(renderToStaticMarkup(<TriggerBadge count={3} tone="warning" />)).toContain(">3<");
    expect(badgeText(150)).toBe("9+");
    expect(renderToStaticMarkup(<TriggerBadge count={0} />)).toBe("");
  });
  test("names carry the counts in words", () => {
    expect(remindersLabel(2)).toBe("Reminders, 2 due");
    expect(remindersLabel(0)).toBe("Reminders");
    expect(notesLabel(4)).toBe("Notes, 4 changed");
    expect(panelsLabel({ notes: 1, due: 2, open: 3, jobs: { running: 0, failed: true } })).toBe("Notes: 1 new or changed; Reminders: 3 open, 2 due; Jobs: none running, last run failed");
  });
  test("notes badge counts notes changed after the last look", () => {
    const seen = Date.parse("2026-12-19T09:00:00Z");
    expect(changedSince([{ updated: "2026-12-19T09:30:00Z" }, { updated: "2026-12-19T08:00:00Z" }, { updated: "2026-12-19T09:00:01Z" }], seen)).toBe(2);
  });
  test("last look: first use starts now (nothing old is new), then the stored time is kept", () => {
    const s = mem();
    expect(readSeen("k", NOW, s)).toBe(NOW);
    expect(readSeen("k", NOW + 5000, s)).toBe(NOW);
    markSeen("k", NOW + 9000, s);
    expect(readSeen("k", NOW + 10_000, s)).toBe(NOW + 9000);
  });
});

describe("shortcuts", () => {
  test("Alt+Shift+R by the physical key, not with Cmd or Ctrl", () => {
    const k = (o: Partial<KeyboardEvent>) => ({ key: "®", code: "KeyR", metaKey: false, ctrlKey: false, shiftKey: true, altKey: true, ...o });
    expect(isAltShift(k({}), "R")).toBe(true);
    expect(isAltShift(k({ ctrlKey: true }), "R")).toBe(false);
    expect(isAltShift(k({ code: "", key: "r" }), "R")).toBe(true);
    expect(isAltShift(k({}), "J")).toBe(false);
    expect(altShiftLabel("R", true)).toBe("⌥⇧R");
    expect(altShiftLabel("R", false)).toBe("Alt+Shift+R");
  });
});
