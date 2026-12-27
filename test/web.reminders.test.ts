import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BulkBar, DueBanner } from "../src/web/components/reminder.bars.tsx";
import { AllDone, NO_REMINDERS, RemindersEmpty } from "../src/web/components/reminder.empty.tsx";
import { ReminderItem } from "../src/web/components/reminder.item.tsx";
import { ReminderList } from "../src/web/components/reminder.list.tsx";
import { QUICK_PLACEHOLDER, QuickAdd } from "../src/web/components/reminder.quick.add.tsx";
import { ReminderSheet } from "../src/web/components/reminder.sheet.tsx";
import { draftBody, draftDue, draftErrors, draftOf, fromLocalInput, PICK, quickBody, snoozePresets, toLocalInput } from "../src/web/lib/reminder.form.model.ts";
import { eachReminder } from "../src/web/lib/reminders.actions.ts";
import { describeChange, whoLabel, type HistoryLine, type Reminder } from "../src/web/lib/reminders.client.ts";
import { authorOf, dueChip, groupOf, groupReminders, matches, paramsOf, projectsOf, queryOf, rangeIds } from "../src/web/lib/reminders.view.ts";

// Wednesday 2 Dec 2026 10:00 local, so day labels never depend on the machine's zone.
const NOW = new Date(2026, 11, 2, 10, 0).getTime();
const at = (d: number, h = 9, m = 0) => new Date(2026, 11, d, h, m).toISOString();
const rem = (over: Partial<Reminder> = {}): Reminder => ({
  id: "r1", text: "Renew the TLS cert", due: at(1), scope: "global", author: "owner", status: "open",
  createdAt: "2026-11-30T09:00:00.000Z", updatedAt: "2026-11-30T09:00:00.000Z", ...over,
});
const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);

describe("grouping by time", () => {
  test("each reminder falls in Overdue, Today, Tomorrow, This week, Later, No date or Done", () => {
    const cases: [Partial<Reminder>, string][] = [
      [{ due: at(2, 8) }, "overdue"], [{ due: at(2, 18) }, "today"], [{ due: at(3, 0) }, "tomorrow"], [{ due: at(3, 23, 59) }, "tomorrow"],
      [{ due: at(4) }, "week"], [{ due: at(6, 23) }, "week"], [{ due: at(7, 0) }, "later"], [{ due: "next-session" }, "none"], [{ status: "done", due: at(9) }, "done"],
    ];
    for (const [over, g] of cases) expect(groupOf(rem(over), NOW)).toBe(g as never);
  });

  test("groups come in reading order with counts, soonest first; empty groups are left out", () => {
    const rows = [rem({ id: "r1", due: at(4) }), rem({ id: "r2", due: at(1) }), rem({ id: "r3", due: at(2, 8) }), rem({ id: "r4", due: "next-session" }), rem({ id: "r5", due: at(4, 8) })];
    const g = groupReminders(rows, NOW);
    expect(g.map((x) => [x.key, x.items.map((r) => r.id)])).toEqual([["overdue", ["r2", "r3"]], ["week", ["r5", "r1"]], ["none", ["r4"]]]);
    expect(g[0]!.label).toBe("Overdue");
  });
});

describe("due chip", () => {
  test("says how late or when, with tone and the exact time", () => {
    expect(dueChip(rem({ due: at(2, 7) }), NOW)).toMatchObject({ label: "Overdue · 3h", tone: "danger" });
    expect(dueChip(rem({ due: at(2, 9, 55) }), NOW).label).toBe("Overdue · 5m");
    expect(dueChip(rem({ due: at(2, 18) }), NOW)).toMatchObject({ label: "Today 18:00", tone: "warning" });
    expect(dueChip(rem({ due: at(3) }), NOW)).toMatchObject({ label: "Tomorrow 09:00", tone: "neutral" });
    expect(dueChip(rem({ due: at(8) }), NOW).label).toBe("Tue 09:00");
    expect(dueChip(rem({ due: at(24, 14, 30) }), NOW).label).toBe("Dec 24 14:30");
    expect(dueChip(rem({ due: new Date(2027, 0, 5, 9).toISOString() }), NOW).label).toBe("Jan 5 2027 09:00");
    expect(dueChip(rem({ due: "next-session" }), NOW)).toMatchObject({ label: "Next session", tone: "info" });
    expect(dueChip(rem({ due: at(3) }), NOW).exact).toBe("Thu 3 Dec 2026, 09:00");
    expect(dueChip(rem({ due: at(1), status: "done" }), NOW)).toMatchObject({ label: "Dec 1 09:00", tone: "neutral" });
  });
});

describe("author, filters and selection", () => {
  test("authors read as names, never raw ids", () => {
    const names = new Map([["abc123", "Release manager"]]);
    expect(authorOf("owner", names)).toEqual({ kind: "owner", name: "You" });
    expect(authorOf("manager:abc123", names)).toEqual({ kind: "manager", name: "Release manager", session: "abc123" });
    expect(authorOf("manager:9826750f", names)).toEqual({ kind: "manager", name: "Manager", session: "9826750f" });
    expect(authorOf("manager:unknown", names)).toEqual({ kind: "manager", name: "Manager" });
  });

  test("the filters round-trip through the URL and default to a clean one", () => {
    const q = queryOf(new URLSearchParams("q=cert&who=mine&scope=global&status=done"));
    expect(q).toEqual({ q: "cert", who: "mine", scope: "global", status: "done" });
    expect(paramsOf(queryOf(new URLSearchParams("who=bogus&status=x")))).toEqual({ q: undefined, who: undefined, scope: undefined, status: undefined });
  });

  test("search, author and scope narrow the list", () => {
    const mine = rem();
    const theirs = rem({ id: "r2", text: "Bump deps", author: "manager:a", scope: "project", project: "/w/app" });
    const base = queryOf(new URLSearchParams());
    expect(matches(mine, { ...base, q: "tls renew" })).toBe(true);
    expect(matches(mine, { ...base, q: "deps" })).toBe(false);
    expect([mine, theirs].filter((r) => matches(r, { ...base, who: "managers" }))).toEqual([theirs]);
    expect([mine, theirs].filter((r) => matches(r, { ...base, who: "mine" }))).toEqual([mine]);
    expect([mine, theirs].filter((r) => matches(r, { ...base, scope: "/w/app" }))).toEqual([theirs]);
    expect([mine, theirs].filter((r) => matches(r, { ...base, scope: "global" }))).toEqual([mine]);
    expect(projectsOf([mine, theirs, theirs])).toEqual(["/w/app"]);
  });

  test("Shift-click selects the range between the anchor and the row, either way", () => {
    const order = ["a", "b", "c", "d"];
    expect(rangeIds(order, "b", "d")).toEqual(["b", "c", "d"]);
    expect(rangeIds(order, "d", "b")).toEqual(["b", "c", "d"]);
    expect(rangeIds(order, null, "c")).toEqual(["c"]);
  });
});

describe("form model", () => {
  const now = new Date(NOW);
  test("a new draft is Global, tomorrow at 9; an existing one keeps its own time and scope", () => {
    const d = draftOf();
    expect(d).toMatchObject({ when: "tomorrow", global: true });
    expect(draftDue(d, now)).toBe(at(3));
    const e = draftOf(rem({ scope: "project", project: "/w/app", due: at(5, 14) }));
    expect(e).toMatchObject({ when: PICK, pick: "2026-12-05T14:00", global: false, project: "/w/app" });
    expect(draftOf(rem({ due: "next-session" })).when).toBe("next");
  });

  test("presets resolve through the server's parser", () => {
    const due = (when: string) => draftDue({ ...draftOf(), when }, now);
    expect(due("later")).toBe(new Date(NOW + 3 * 3_600_000).toISOString());
    expect(due("week")).toBe(at(7));
    expect(due("next")).toBe("next-session");
    expect(due(PICK)).toBeNull();
  });

  test("errors per field", () => {
    expect(draftErrors({ ...draftOf(), text: " " }, now)).toEqual({ text: "Write what to be reminded of." });
    expect(Object.keys(draftErrors({ text: "x".repeat(301), when: PICK, pick: "", global: false, project: "", telegram: true }, now))).toEqual(["text", "when", "project"]);
    expect(draftErrors({ ...draftOf(), text: "ok" }, now)).toEqual({});
  });

  test("the body: add sends the scope and time; an edit sends only what changed", () => {
    expect(draftBody({ ...draftOf(), text: " Ship " }, undefined, now)).toEqual({ text: "Ship", at: at(3), global: true });
    expect(draftBody({ ...draftOf(), text: "Ship", telegram: false }, undefined, now)).toEqual({ text: "Ship", at: at(3), global: true, telegram: false });
    expect(draftBody({ ...draftOf(), text: "Ship", when: "next", global: false, project: "/w" }, undefined, now)).toEqual({ text: "Ship", nextSession: true, project: "/w" });
    const r = rem({ due: at(5, 14) });
    expect(draftBody({ ...draftOf(r), text: "New text" }, r, now)).toEqual({ text: "New text" });
    expect(draftBody({ ...draftOf(r), pick: "2026-12-06T08:00" }, r, now)).toEqual({ text: r.text, at: at(6, 8) });
    expect(draftBody({ ...draftOf(r), global: false, project: "/w" }, r, now)).toEqual({ text: r.text, project: "/w" });
    const masked = rem({ scope: "project", project: "~/<private:ab12>", due: at(5, 14) }); // as the API shows it in privacy mode
    expect(draftBody({ ...draftOf(masked), text: "Edited" }, masked, now)).toEqual({ text: "Edited" });
  });

  test("a picked time that has passed is refused, except an edit keeping its own time", () => {
    const past = { ...draftOf(), text: "x", when: PICK, pick: "2026-12-02T09:00" };
    expect(draftErrors(past, now).when).toBe("That time has passed. Pick a time ahead.");
    expect(draftErrors(past, now, rem({ due: at(2, 9) })).when).toBeUndefined();
    expect(draftErrors({ ...past, pick: "2026-12-02T11:00" }, now).when).toBeUndefined();
  });

  test("an edit treats the same instant in another ISO spelling as unchanged", () => {
    const r = rem({ due: at(5, 14).replace(".000Z", "Z") });
    expect(draftBody({ ...draftOf(r), text: "t" }, r, now)).toEqual({ text: "t" });
  });

  test("quick add posts the page's project filter as the API showed it, else Global", () => {
    expect(quickBody("Ship", at(3), "[path 1a2b3c4d]")).toEqual({ text: "Ship", at: at(3), project: "[path 1a2b3c4d]" });
    expect(quickBody("Ship", "next-session")).toEqual({ text: "Ship", nextSession: true, global: true });
  });

  test("snooze presets drop This evening once the evening is close", () => {
    expect(snoozePresets(new Date(2026, 11, 2, 10)).map((p) => p.label)).toEqual(["Tomorrow morning", "1 hour", "This evening", "Next week"]);
    expect(snoozePresets(new Date(2026, 11, 2, 17)).map((p) => p.label)).toEqual(["Tomorrow morning", "1 hour", "Next week"]);
  });

  test("datetime-local values round-trip in local time", () => {
    expect(toLocalInput(at(2, 9))).toBe("2026-12-02T09:00");
    expect(fromLocalInput("2026-12-02T09:00")).toBe(at(2, 9));
    expect(fromLocalInput("")).toBeNull();
    expect(toLocalInput("next-session")).toBe("");
  });
});

describe("rendering", () => {
  const row = (over: Partial<Parameters<typeof ReminderItem>[0]> = {}) => html(createElement(ReminderItem, {
    r: rem(), now: NOW, author: { kind: "owner", name: "You" }, canWrite: true, selected: false, expanded: false, active: true,
    onClick: () => {}, onComplete: () => {}, onSnooze: () => {}, onAct: () => {}, ...over,
  }));

  test("a row: round checkbox, one-line title, chips, owner lock and hover actions with 44px phone targets", () => {
    const h = row();
    expect(h).toContain('role="checkbox" aria-checked="false" aria-label="Complete: Renew the TLS cert"');
    expect(h).toContain("truncate");
    expect(h).toContain("Overdue · 1d");
    expect(h).toContain("Global");
    expect(h).toContain(">You<");
    expect(h).toContain("Only you can change this");
    expect(h).toContain('aria-label="Snooze: Renew the TLS cert"');
    expect(h).toContain('aria-label="Edit: Renew the TLS cert"');
    expect(h.match(/max-sm:size-11/g)!.length).toBeGreaterThanOrEqual(3);
  });

  test("a manager's row names it, links its chat, and never shows the raw id as the label", () => {
    const h = row({ r: rem({ author: "manager:9826750f-d90c", scope: "project", project: "/work/makuro-solusi/claude-smart-model" }), author: authorOf("manager:9826750f-d90c", new Map()) });
    expect(h).toContain(">Manager<");
    expect(h).toContain('href="#/workspace?chat=9826750f-d90c"');
    expect(h).toContain(">claude-smart-model<");
    expect(h).not.toContain("Only you can change this");
  });

  test("read-only: the checkbox is locked and edits are gone, with the reason", () => {
    const h = row({ canWrite: false });
    expect(h).toContain('aria-disabled="true"');
    expect(h).not.toContain("Snooze: ");
    expect(h).toContain("read-only");
  });

  test("done rows are checked and struck through; expanded rows wrap", () => {
    const h = row({ r: rem({ status: "done" }), expanded: true });
    expect(h).toContain('aria-checked="true"');
    expect(h).toContain("line-through");
    expect(h).toContain("whitespace-pre-wrap");
  });

  test("the list labels each group with its count and keeps Done collapsed until asked", () => {
    const groups = groupReminders([rem(), rem({ id: "r2", due: at(3) }), rem({ id: "r3", status: "done" })], NOW);
    const props = { groups, now: NOW, names: new Map(), canWrite: true, selected: new Set<string>(), onSelect: () => {}, onClearSelection: () => {}, onComplete: () => {}, onSnooze: () => {}, onAct: () => {} };
    const closed = html(createElement(ReminderList, { ...props, doneOpen: false }));
    expect(closed).toContain('aria-label="Overdue, 1"');
    expect(closed).toContain('aria-label="Tomorrow, 1"');
    for (const picture of ["lucide-triangle-alert", "lucide-clock", "lucide-check"]) expect(closed).toContain(picture);
    expect(closed).toContain('aria-expanded="false"');
    expect(closed).not.toContain('data-reminder="r3"');
    expect(html(createElement(ReminderList, { ...props, doneOpen: true }))).toContain('data-reminder="r3"');
  });

  test("quick add, banner, bulk bar, empty states and the sheet", () => {
    expect(html(createElement(QuickAdd, { onAdded: () => {}, onMore: () => {} }))).toContain(`placeholder="${QUICK_PLACEHOLDER}"`);
    const preview = html(createElement(QuickAdd, { initial: "Call Bob next session", onAdded: () => {}, onMore: () => {} }));
    expect(preview).toContain("Next session");
    expect(preview).toContain("Read “next session” as the time.");
    expect(html(createElement(DueBanner, { count: 3, canWrite: true, busy: false, onSnooze: () => {}, onDone: () => {} }))).toContain("3 reminders are due");
    expect(html(createElement(DueBanner, { count: 0, canWrite: true, busy: false, onSnooze: () => {}, onDone: () => {} }))).toBe("");
    const bar = html(createElement(BulkBar, { count: 2, canWrite: true, busy: false, onComplete: () => {}, onSnooze: () => {}, onDelete: () => {}, onClear: () => {} }));
    for (const s of ["2 selected", "Complete", "Snooze", "Delete"]) expect(bar).toContain(s);
    const empty = html(createElement(RemindersEmpty, { canWrite: true, onExample: () => {} }));
    expect(empty).toContain(NO_REMINDERS);
    expect(empty).toContain("tomorrow 9am");
    expect(empty).not.toContain("Add with all options");
    expect(html(createElement(QuickAdd, { onAdded: () => {}, onMore: () => {} }))).toContain('aria-label="All options"');
    expect(html(createElement(AllDone, { filtered: false }))).toContain("All done");
    const sheet = html(createElement(ReminderSheet, { open: true, onDone: () => {}, onClose: () => {} }));
    for (const s of ["Later today", "Tomorrow 9:00", "Next week", "Next session", "Pick…", "Global", "A project"]) expect(sheet).toContain(s);
  });
});

test("a bulk write splits what it changed from what failed, with every reason", async () => {
  const seen: string[] = [];
  const write = async (r: Reminder) => { seen.push(r.id); if (r.id === "r2") throw new Error("reminder r2 not found"); };
  const res = await eachReminder([rem(), rem({ id: "r2" }), rem({ id: "r3" })], write);
  expect(seen).toEqual(["r1", "r2", "r3"]);
  expect(res.done.map((r) => r.id)).toEqual(["r1", "r3"]); // these get the toast and its Undo
  expect(res.failed.map((r) => r.id)).toEqual(["r2"]); // only these stay selected
  expect(res.error).toBe("1 of 3 failed: r2 (reminder r2 not found)");
  expect((await eachReminder([rem()], async () => {})).error).toBeNull();
});

test("history lines say who, what and before to after; an add lists its fields; a delete shows the status change", () => {
  const before = rem();
  const edit: HistoryLine = { at: "2026-12-01T10:00:00.000Z", by: "owner", op: "edit", id: "r1", before, after: rem({ text: "Renew the cert", due: at(2) }) };
  const d = describeChange(edit);
  expect(d.title).toBe("Edited");
  expect(d.changes[0]).toBe('Text: "Renew the TLS cert" → "Renew the cert"');
  expect(d.changes[1]).toMatch(/^Time: .+ → .+/);
  expect(describeChange({ at: edit.at, by: "owner", op: "rm", id: "r1", before, after: rem({ status: "deleted" }) })).toEqual({ title: "Deleted", changes: ["Status: open → deleted"] });
  expect([whoLabel("owner"), whoLabel("manager:1a2b3c4d9999"), whoLabel("system")]).toEqual(["Owner", "a manager that is gone", "System"]);
});
