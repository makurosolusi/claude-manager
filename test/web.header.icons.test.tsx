// T-507: the Workspace header's badges: their rules and words (what the header holds: web.header.more.test.tsx).
import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { WorkspaceFrame } from "../src/web/components/workspace.frame.tsx";
import { HeaderBadge } from "../src/web/components/workspace.float.shell.tsx";
import { PanelsMenu, panelsLabel, panelsMark, panelsTotal } from "../src/web/components/workspace.floats.tsx";
import { badgeText, chatMark, chatWords, jobsMark, jobsWords, notesMark, notesWords, remindersMark, remindersWords } from "../src/web/lib/workspace.floats.ts";
import type { FloatBadges } from "../src/web/lib/workspace.floats.use.ts";

const badges = (over: Partial<FloatBadges> = {}): FloatBadges => ({ chat: 0, notes: 0, due: 0, open: 0, jobs: { running: 0, failed: false }, ...over });
const frame = () => renderToStaticMarkup(createElement(WorkspaceFrame, {
  rail: () => null, title: "Chat", newChatHref: "#/workspace", open: false, setOpen: () => {}, onRename: () => {}, minimize: () => {},
  panel: { node: null, open: true, toggle: () => {} }, children: createElement("main", null, "chat"),
}));

describe("badge rules", () => {
  test("Reminders: every open one, amber when any is due, nothing with none open", () => {
    expect(remindersMark({ open: 3, due: 1 })).toEqual({ text: "3", tone: "warning" });
    expect(remindersMark({ open: 3, due: 0 })).toEqual({ text: "3", tone: "neutral" });
    expect(remindersMark({ open: 0, due: 0 })).toBeNull();
  });
  test("Notes: new or changed since last seen, hidden at 0", () => {
    expect(notesMark(2)).toEqual({ text: "2", tone: "neutral" });
    expect(notesMark(0)).toBeNull();
  });
  test("Jobs: running count; none running shows a red ! only after a failed run", () => {
    expect(jobsMark({ running: 2, failed: true })).toEqual({ text: "2", tone: "neutral" });
    expect(jobsMark({ running: 0, failed: true })).toEqual({ text: "!", tone: "danger" });
    expect(jobsMark({ running: 0, failed: false })).toBeNull();
  });
  test("counts cap at 9+", () => {
    expect(badgeText(9)).toBe("9");
    expect(badgeText(10)).toBe("9+");
    expect(remindersMark({ open: 42, due: 0 })?.text).toBe("9+");
  });
  test("the badge is a 16 px pill pinned to the corner, tabular numbers, hidden from screen readers", () => {
    const html = renderToStaticMarkup(<HeaderBadge mark={{ text: "3", tone: "warning" }} />);
    for (const c of ["absolute", "h-4", "min-w-4", "tabular-nums", "bg-tone-warning"]) expect(html).toContain(c);
    expect(html).toContain('aria-hidden="true"');
    expect(renderToStaticMarkup(<HeaderBadge mark={null} />)).toBe("");
  });
});

describe("desktop triggers", () => {
  test("each trigger is named with its totals (no data yet: nothing to count, no badge)", () => {
    const html = frame();
    expect(html).toContain('aria-label="Notes: nothing new"');
    expect(html).toContain('aria-label="Reminders: none open"');
    expect(html).toContain('aria-label="Jobs: none running"');
    expect(html).not.toContain("data-badge=");
  });
  test("Reminders shows the open count, amber when one is due", async () => {
    const { RemindersFloat } = await import("../src/web/components/reminders.float.tsx");
    const html = renderToStaticMarkup(<RemindersFloat badge={{ open: 12, due: 1 }} tick={0} refresh={() => {}} />);
    expect(html).toContain('aria-label="Reminders: 12 open, 1 due"');
    expect(html).toContain('data-badge="warning"');
    expect(html).toContain(">9+<");
  });
});

describe("words", () => {
  test("each trigger states its totals", () => {
    expect(chatWords(3)).toBe("Chat: 3 unread");
    expect(chatWords(0)).toBe("Chat: nothing new");
    expect(chatMark(12)).toEqual({ text: "9+", tone: "neutral" });
    expect(chatMark(0)).toBeNull();
    expect(remindersWords({ open: 3, due: 1 })).toBe("Reminders: 3 open, 1 due");
    expect(remindersWords({ open: 0, due: 0 })).toBe("Reminders: none open");
    expect(notesWords(2)).toBe("Notes: 2 new or changed");
    expect(notesWords(0)).toBe("Notes: nothing new");
    expect(jobsWords({ running: 1, failed: false })).toBe("Jobs: 1 running");
    expect(jobsWords({ running: 0, failed: true })).toBe("Jobs: none running, last run failed");
  });
});

describe("phone Panels menu", () => {
  test("its badge is the sum, amber when a reminder is due", () => {
    const b = badges({ chat: 2, notes: 2, open: 3, due: 1, jobs: { running: 1, failed: false } });
    expect(panelsTotal(b)).toBe(8);
    expect(panelsMark(b)).toEqual({ text: "8", tone: "warning" });
    expect(panelsMark(badges())).toBeNull();
    expect(panelsMark(badges({ jobs: { running: 0, failed: true } }))).toEqual({ text: "!", tone: "danger" });
  });
  test("the trigger names every total and shows the sum", () => {
    const b = badges({ notes: 2, open: 3, due: 1 });
    const html = renderToStaticMarkup(<PanelsMenu badges={b} />);
    expect(html).toContain(`aria-label="${panelsLabel(b)}"`);
    expect(html).toContain(">5<");
    expect(html).toContain("sm:hidden");
    expect(renderToStaticMarkup(<PanelsMenu badges={badges({ chat: 3 })} />)).toMatch(/role="menuitem" aria-label="Chat: 3 unread"/);
  });
  test("other pages have no Panels menu, so the top bar keeps the Chat button at every width", async () => {
    const { ChatFloat } = await import("../src/web/components/people.float.tsx");
    const cls = (html: string) => html.match(/<button[^>]*id="chat-float-toggle"[^>]*>/)![0];
    expect(cls(renderToStaticMarkup(<ChatFloat />))).toContain("max-sm:hidden");
    expect(cls(renderToStaticMarkup(<ChatFloat always />))).not.toContain("max-sm:hidden");
  });
});
