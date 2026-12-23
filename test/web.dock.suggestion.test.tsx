import { afterEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { HideSuggestion, ScheduleSuggestion } from "../src/habits/habits.types.ts";
import { startForm } from "../src/web/components/job.form.tsx";
import { DockCard } from "../src/web/components/workspace.dock.cards.tsx";
import { RulesView } from "../src/web/components/workspace.dock.rules.tsx";
import { formOfHabit, SuggestionLine, suggestionWords, SuggestionView } from "../src/web/components/workspace.dock.suggestion.tsx";
import { refusal } from "../src/web/lib/drive.guard.ts";
import { blockedReason, jobBody, validateForm } from "../src/web/lib/job.form.model.ts";
import { DOCK_USAGE_KEY, openedOn, readUsage, seenOn, UNUSED_DAYS, unusedOf, type DockUsage } from "../src/web/lib/workspace.dock.usage.ts";
import type { DockCardId } from "../src/web/lib/workspace.layout.ts";

const weekly: ScheduleSuggestion = { id: "s:x", kind: "schedule", title: "Buat <b>ringkasan</b>", rhythm: "weekly", weekday: 1, at: "09:15", project: "/work/app", brief: "Buat <b>ringkasan</b> minggu ini" };
const hide: HideSuggestion = { id: "hide:notes", kind: "hide", widget: "notes" };
const g = globalThis as unknown as { localStorage?: unknown };
const real = g.localStorage;
afterEach(() => { g.localStorage = real; });

describe("the line", () => {
  const html = (s: ScheduleSuggestion | HideSuggestion) => renderToStaticMarkup(createElement(SuggestionView, { s, busy: false, problem: null, onYes: () => {}, onNo: () => {} }));
  test("his old request is quoted as plain text, with two buttons and no number or alert", () => {
    const out = html(weekly);
    expect(out).toContain("You ask for “Buat &lt;b&gt;ringkasan&lt;/b&gt;” every Monday. Make it a schedule?");
    expect(out.match(/<button/g)).toHaveLength(2);
    expect(out).toContain(">No thanks</button>");
    expect(out).not.toMatch(/role="(alert|status)"/);
    expect([suggestionWords({ ...weekly, rhythm: "daily" }).text, suggestionWords({ ...weekly, rhythm: "weekdays" }).text].map((t) => t.split("” ")[1])).toEqual(["every day. Make it a schedule?", "every weekday. Make it a schedule?"]);
    expect(html(hide)).toContain("You have not opened Notes here in 30 days of use. Hide it?");
  });
  test("nothing known, nothing drawn", () => {
    expect(renderToStaticMarkup(createElement(SuggestionLine, { unused: "notes", onWidget: () => {} }))).toBe("");
  });
  test("a manager that drives the page may not press it", () => {
    expect(html(hide)).toContain('data-drive="owner"');
    expect(refusal({ route: "/workspace", name: "Hide it", chain: [{ tag: "BUTTON" }, { tag: "SECTION", drive: "owner" }] })).toBe("marked for the owner only");
  });
  test("the form is filled in, and cannot be sent before he chose who does it", () => {
    const f = startForm(formOfHabit(weekly));
    expect(blockedReason(validateForm(f))).toBe("Choose an agent.");
    expect(jobBody({ ...f, agent: "coder" }, "Asia/Makassar")).toMatchObject({ type: "schedule", brief: weekly.brief, project: "/work/app", schedule: { at: "09:15", days: [1], tz: "Asia/Makassar" } });
    expect(startForm(formOfHabit({ ...weekly, rhythm: "daily" })).preset).toBe("daily");
  });
});

describe("a widget he never opens", () => {
  const shown: DockCardId[] = ["needs", "work", "now", "notes", "people"];
  const after = (days: number, u: DockUsage = {}): DockUsage => Array.from({ length: days }, (_, i) => `d${i}`).reduce((x, d) => seenOn(seenOn(x, shown, d), shown, d), u);
  test("only after 30 days of use, a day counting once; what is read at a glance never", () => {
    expect(unusedOf(after(UNUSED_DAYS - 1), shown, [])).toBeNull();
    expect(unusedOf(after(UNUSED_DAYS), shown, [])).toBe("notes");
    expect(unusedOf(after(UNUSED_DAYS), ["needs", "work", "now"], [])).toBeNull();
  });
  test("opening it once starts the count again; one he turned on himself is left alone", () => {
    const u = openedOn(after(UNUSED_DAYS), "notes", "d30");
    expect(unusedOf(u, ["notes"], [])).toBeNull();
    expect(unusedOf(after(UNUSED_DAYS), shown, ["notes"])).toBe("people");
  });
  test("a damaged count starts at zero, and each card says which widget it is", () => {
    g.localStorage = { getItem: (k: string) => (k === DOCK_USAGE_KEY ? '{"notes":{"days":"x"},"people":{"days":3,"last":"d2"},"zzz":1}' : null) };
    expect(readUsage()).toEqual({ people: { days: 3, last: "d2" } });
    expect(renderToStaticMarkup(createElement(DockCard, { id: "notes", title: "Notes", collapsed: false, onToggle: () => {}, children: null }))).toContain('data-widget="notes"');
  });
});

describe("the rules it follows", () => {
  test("a count that opens to his words and to where he changes them; none, no line", () => {
    const out = renderToStaticMarkup(createElement(RulesView, { rules: [{ id: "g1", text: "Jawab singkat" }, { id: "g2", text: "Selalu beri saran" }] }));
    expect(out).toContain("Follows 2 of your rules");
    expect(out).toContain("Jawab singkat</li>");
    expect(out).toMatch(/href="#\/memory\/_global[^"]*"/);
    expect(renderToStaticMarkup(createElement(RulesView, { rules: [] }))).toBe("");
  });
});
