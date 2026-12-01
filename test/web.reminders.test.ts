import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DataTable } from "../src/web/components/data.table.tsx";
import { ReminderDialog } from "../src/web/components/reminder.dialog.tsx";
import { ReminderRowMenu } from "../src/web/components/reminder.row.menu.tsx";
import { DUE_NOW_LABEL, reminderColumns } from "../src/web/components/reminders.columns.tsx";
import {
  describeChange, fmtDue, fromLocalInput, isDueNow, quickPicks, reminderFilter, toLocalInput, whoLabel, type HistoryLine, type Reminder,
} from "../src/web/lib/reminders.client.ts";
import { NO_REMINDERS } from "../src/web/pages/reminders.page.tsx";

const NOW = Date.parse("2026-12-01T10:00:00.000Z");
const rem = (over: Partial<Reminder> = {}): Reminder => ({
  id: "r1", text: "Renew the TLS cert", due: "2026-12-01T09:00:00.000Z", scope: "global", author: "owner", status: "open",
  createdAt: "2026-11-30T09:00:00.000Z", updatedAt: "2026-11-30T09:00:00.000Z", ...over,
});
const table = (rows: Reminder[], canWrite = true) =>
  renderToStaticMarkup(createElement(DataTable<Reminder>, { label: "Reminders", rows, columns: reminderColumns(canWrite, () => {}), rowKey: (r) => r.id, empty: NO_REMINDERS }));

test("due reads relative with the exact time on hover, in both directions, and next session by name", () => {
  expect(fmtDue("2026-12-01T10:30:00.000Z", NOW)).toBe("in 30m");
  expect(fmtDue("2026-12-01T15:00:00.000Z", NOW)).toBe("in 5h");
  expect(fmtDue("2026-12-04T10:00:00.000Z", NOW)).toBe("in 3d");
  expect(fmtDue("2026-12-01T09:00:00.000Z", NOW)).toBe("1h ago");
  expect(fmtDue("next-session", NOW)).toBe("Next session");
  expect(isDueNow(rem(), NOW)).toBe(true);
  expect(isDueNow(rem({ status: "done" }), NOW)).toBe(false);
  expect(isDueNow(rem({ due: "next-session" }), NOW)).toBe(false);
  expect(isDueNow(rem({ due: "2026-12-02T09:00:00.000Z" }), NOW)).toBe(false);
});

test("the table shows Reminder, Due, Scope, Author, Status and the Due now badge only for a due open reminder", () => {
  const html = table([rem({ due: "2020-01-01T09:00:00.000Z" }), rem({ id: "r2", text: "Later", due: "2099-01-01T09:00:00.000Z", scope: "project", project: "/work/acme/app", author: "manager:1a2b3c4d9999", status: "snoozed" }), rem({ id: "r3", status: "done", text: "Done one" })]);
  for (const h of ["Reminder", "Due", "Scope", "Author", "Status"]) expect(html).toContain(h);
  expect(html.match(new RegExp(`>${DUE_NOW_LABEL}<`, "g"))).toHaveLength(1);
  expect(html).toMatch(/<time dateTime="2020-01-01T09:00:00.000Z" title="[^"]+"/);
  expect(html).toContain("Global");
  expect(html).toContain("acme/app");
  expect(html).toContain("Owner");
  expect(html).toContain("Manager 1a2b3c4d");
  for (const s of ["Open", "Snoozed", "Done"]) expect(html).toContain(s);
});

test("empty state says what reminders are for", () => {
  expect(table([])).toContain("No reminders yet. Add one");
});

test("the row menu: owner gets every action with 44px targets on phones, a reader only History, Reopen replaces Mark done", () => {
  const menu = (r: Reminder, canWrite: boolean) => renderToStaticMarkup(createElement(ReminderRowMenu, { r, canWrite, onAct: () => {} }));
  const full = menu(rem(), true);
  for (const label of [">Edit<", ">Snooze<", ">Mark done<", ">History<", ">Delete<"]) expect(full).toContain(label);
  expect(full.match(/min-h-11/g)!.length).toBeGreaterThanOrEqual(5);
  expect(full).toContain("max-sm:size-11");
  const done = menu(rem({ status: "done" }), true);
  expect(done).toContain(">Reopen<");
  expect(done).not.toContain(">Snooze<");
  const read = menu(rem(), false);
  expect(read).toContain(">History<");
  for (const label of [">Edit<", ">Delete<", ">Mark done<"]) expect(read).not.toContain(label);
});

test("the add dialog has text, a datetime-local input, the three quick picks and Global", () => {
  const html = renderToStaticMarkup(createElement(ReminderDialog, { mode: "add", open: true, onSubmit: async () => {}, onClose: () => {} }));
  expect(html).toContain("Add reminder");
  expect(html).toContain('type="datetime-local"');
  for (const q of ["In 1 hour", "Tomorrow 9am", "Next session"]) expect(html).toContain(q);
  expect(html).toContain("Global");
  expect(html).toContain("<textarea");
  const edit = renderToStaticMarkup(createElement(ReminderDialog, { mode: "edit", reminder: rem(), open: true, onSubmit: async () => {}, onClose: () => {} }));
  expect(edit).toContain("Renew the TLS cert");
  expect(edit).not.toContain("Global");
  const snooze = renderToStaticMarkup(createElement(ReminderDialog, { mode: "snooze", reminder: rem(), open: true, onSubmit: async () => {}, onClose: () => {} }));
  expect(snooze).not.toContain("<textarea");
  expect(snooze).toContain(">Snooze<");
});

test("quick picks and the datetime-local conversion round-trip in local time", () => {
  const [hour, tomorrow, session] = quickPicks(new Date(2026, 11, 1, 10, 0));
  expect(Date.parse(hour!.due) - new Date(2026, 11, 1, 10, 0).getTime()).toBe(3_600_000);
  expect(toLocalInput(tomorrow!.due)).toBe("2026-12-02T09:00");
  expect(session).toEqual({ label: "Next session", due: "next-session" });
  expect(fromLocalInput("2026-12-02T09:00")).toBe(new Date(2026, 11, 2, 9, 0).toISOString());
  expect(fromLocalInput("")).toBeNull();
  expect(toLocalInput("next-session")).toBe("");
});

test("history lines say who, what and before to after; an add lists its fields; a delete shows the status change", () => {
  const before = rem();
  const edit: HistoryLine = { at: "2026-12-01T10:00:00.000Z", by: "owner", op: "edit", id: "r1", before, after: rem({ text: "Renew the cert", due: "2026-12-02T09:00:00.000Z" }) };
  const d = describeChange(edit);
  expect(d.title).toBe("Edited");
  expect(d.changes).toHaveLength(2);
  expect(d.changes[0]).toBe('Text: "Renew the TLS cert" → "Renew the cert"');
  expect(d.changes[1]).toMatch(/^Time: .+ → .+/);
  expect(describeChange({ at: edit.at, by: "manager:abc", op: "add", id: "r1", after: before }).changes).toEqual(['Text: "Renew the TLS cert"', expect.stringMatching(/^Time: /), "Scope: Global"]);
  expect(describeChange({ at: edit.at, by: "owner", op: "rm", id: "r1", before, after: rem({ status: "deleted" }) })).toEqual({ title: "Deleted", changes: ["Status: open → deleted"] });
  expect(describeChange({ at: edit.at, by: "system", op: "due", id: "r1", before, after: rem({ notifiedAt: edit.at }) })).toEqual({ title: "Came due", changes: [] });
  expect([whoLabel("owner"), whoLabel("manager:1a2b3c4d9999"), whoLabel("system")]).toEqual(["Owner", "Manager 1a2b3c4d", "System"]);
});

test("the status filter reads from the URL; unknown means open", () => {
  expect(["open", "done", "all", "x", null].map(reminderFilter)).toEqual(["open", "done", "all", "open", "open"]);
});
