import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { readWhen, ReminderAddForm, RemindersFloatList } from "../src/web/components/reminders.float.list.tsx";
import { quickBody } from "../src/web/lib/reminder.form.model.ts";
import { panelsLabel } from "../src/web/components/workspace.floats.tsx";
import { HeaderBadge } from "../src/web/components/workspace.float.shell.tsx";
import { altShiftLabel, badgeText, changedSince, notesMark, notesWords, remindersMark, remindersWords, isAltShift, markSeen, readSeen, remindersInOrder } from "../src/web/lib/workspace.floats.ts";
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
    const html = renderToStaticMarkup(<RemindersFloatList due={[rem("r3", "2026-12-19T08:00:00Z")]} upcoming={[rem("r1", "2026-12-20T09:00:00Z")]} now={NOW} busy={false} onDone={noop} onSnooze={noop} onExample={noop} />);
    expect(html).toMatch(/<section aria-label="Due"[\s\S]*?>Due<\/span><span[^>]*>1</);
    expect(html).toMatch(/<section aria-label="Upcoming"[\s\S]*?>Upcoming<\/span><span[^>]*>1</);
    expect(html).toContain("Mark done: text r3");
    expect(html).toContain("Snooze: text r1");
    expect(html.indexOf("text r3")).toBeLessThan(html.indexOf("text r1"));
  });
  test("an overdue row offers Done and Snooze 1h as words; an upcoming one keeps the icons", () => {
    const html = renderToStaticMarkup(<RemindersFloatList due={[rem("r3", "2026-12-19T08:00:00Z")]} upcoming={[rem("r1", "2026-12-20T09:00:00Z")]} now={NOW} busy={false} onDone={noop} onSnooze={noop} onExample={noop} />);
    expect(html).toMatch(/data-reminder="r3" data-overdue="true"/);
    expect(html).toMatch(/aria-label="Snooze 1 hour: text r3"[^>]*>.*Snooze 1h<\/button>/);
    expect(html).not.toContain("Snooze 1 hour: text r1");
    expect(html).toMatch(/aria-label="Mark done: text r1" title="Mark done"/);
  });
  test("the panel shows at most 20 open reminders, then Show more with the count left", () => {
    const upcoming = Array.from({ length: 23 }, (_, i) => rem(`r${i + 1}`, `2026-12-2${Math.floor(i / 10)}T${String(10 + (i % 10)).padStart(2, "0")}:00:00Z`));
    const html = renderToStaticMarkup(<RemindersFloatList due={[]} upcoming={upcoming} now={NOW} busy={false} onDone={noop} onSnooze={noop} onExample={noop} />);
    expect(html.match(/data-reminder=/g)?.length).toBe(20);
    expect(html).toContain("Show more (3 left)");
  });
  test("the add form has Send to Telegram ticked; with no chat paired it offers Link Telegram instead", () => {
    const form = (linked?: boolean) => renderToStaticMarkup(<ReminderAddForm onAdd={async () => true} busy={false} linked={linked} />);
    expect(form()).toMatch(/<input type="checkbox"[^>]*checked=""[^>]*\/>Send to Telegram when due/);
    expect(form(false)).toContain("Telegram not linked");
    expect(form(false)).toMatch(/href="#\/settings\/notifications\?focus=telegram"[^>]*>Link Telegram</);
    expect(form(false)).not.toContain("type=\"checkbox\"");
    expect(form(true)).not.toContain("Telegram not linked");
    expect(form()).not.toContain("Telegram not linked");
    expect(quickBody("x", "2026-12-20T09:00:00Z", undefined, false)).toEqual({ text: "x", at: "2026-12-20T09:00:00Z", global: true, telegram: false });
    expect(quickBody("x", NEXT_SESSION)).toEqual({ text: "x", nextSession: true, global: true });
  });
  test("the add form has quick-time chips and previews the time it reads", () => {
    const html = renderToStaticMarkup(<ReminderAddForm onAdd={async () => true} busy={false} />);
    expect(html).toContain("aria-label=\"Quick times\"");
    expect(html).toContain(">In 1 hour</button>");
    expect(html).toContain(">Tomorrow 9:00</button>");
    expect(html).toMatch(/id="reminder-when-preview"[\s\S]*Reminds you[\s\S]*Next session/);
    const seeded = renderToStaticMarkup(<ReminderAddForm onAdd={async () => true} busy={false} initial={{ text: "Check the deploy", when: "in 2h" }} />);
    expect(seeded).toContain("value=\"Check the deploy\"");
    expect(seeded).toContain("value=\"in 2h\"");
    expect(seeded).not.toContain("(no time given)");
  });
  test("nothing open teaches with example chips, not a bare line", () => {
    const html = renderToStaticMarkup(<RemindersFloatList due={[]} upcoming={[]} now={NOW} busy={false} onDone={noop} onSnooze={noop} onExample={noop} />);
    expect(html).toContain("Nothing to remember right now");
    expect(html).toContain("aria-label=\"Examples\"");
    expect(html).not.toContain("No open reminders.");
  });
});

describe("trigger badges", () => {
  test("a count shows, 9+ past 9, nothing at zero", () => {
    expect(renderToStaticMarkup(<HeaderBadge mark={remindersMark({ open: 3, due: 1 })} />)).toContain(">3<");
    expect(badgeText(150)).toBe("9+");
    expect(renderToStaticMarkup(<HeaderBadge mark={notesMark(0)} />)).toBe("");
  });
  test("names carry the counts in words", () => {
    expect(remindersWords({ open: 2, due: 2 })).toBe("Reminders: 2 open, 2 due");
    expect(remindersWords({ open: 0, due: 0 })).toBe("Reminders: none open");
    expect(notesWords(4)).toBe("Notes: 4 new or changed");
    expect(panelsLabel({ chat: 0, notes: 1, due: 2, open: 3, jobs: { running: 0, failed: true } })).toBe("Chat: nothing new; Notes: 1 new or changed; Reminders: 3 open, 2 due; Jobs: none running, last run failed");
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
