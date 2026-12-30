// D22, D24, H2, T-1146: the chat header is the title, Notes, Reminders, Files and tools, and More; with room also the five icons, else they are entries in More.
import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { WorkspaceFrame } from "../src/web/components/workspace.frame.tsx";
import { HeaderIcons, MoreMenu, moreLabel, moreMarks, type MoreFacts } from "../src/web/components/workspace.header.more.tsx";
import { headTitle, isGenericTitle } from "../src/web/lib/workspace.title.ts";
import type { Journey } from "../src/board/journey.types.ts";

/** The names of the header's own controls: in <header>, outside every menu, not hidden. */
async function shown(html: string): Promise<string[]> {
  const names: string[] = [];
  let menu = 0, hidden = 0;
  await new HTMLRewriter()
    .on("header [popover]", { element(e) { menu++; e.onEndTag(() => void menu--); } })
    .on("header dialog", { element(e) { hidden++; e.onEndTag(() => void hidden--); } })
    .on("header [data-parked]", { element(e) { hidden++; e.onEndTag(() => void hidden--); } })
    .on("header button", { element(e) { if (!menu && !hidden && e.getAttribute("aria-hidden") !== "true") names.push(e.getAttribute("aria-label") ?? ""); } })
    .transform(new Response(html)).text();
  return names;
}
const entries = (html: string) => [...html.matchAll(/role="menuitem(?:radio)?"[^>]*data-more="([\w-]+)"|data-more="([\w-]+)"[^>]*role="menuitem(?:radio)?"/g)].map((m) => m[1] ?? m[2]);
const frame = (over: Partial<Parameters<typeof WorkspaceFrame>[0]> = {}) => renderToStaticMarkup(createElement(WorkspaceFrame, {
  rail: () => null, title: "Login page", newChatHref: "#/workspace", open: false, setOpen: () => {}, onRename: () => {}, chat: { onDelete: () => {}, details: "#/managers/m1" },
  panel: { node: null, open: false, toggle: () => {} }, children: createElement("main", null, "chat"), ...over,
}));
const facts = (over: Partial<MoreFacts> = {}): MoreFacts => ({ live: false, presence: "2 managers idle", busy: false, badges: { chat: 0, notes: 0, due: 0, open: 0, jobs: { running: 0, failed: false } }, asleep: false, companionAway: false, phone: false, atWork: 0, ...over });
const menu = (over: Partial<Parameters<typeof MoreMenu>[0]> = {}) => renderToStaticMarkup(createElement(MoreMenu, { facts: facts(), chat: { onRename: () => {}, onDelete: () => {}, details: "#/managers/m1" }, panel: { open: false, toggle: () => {} }, ...over }));

describe("a header with room (T-1146)", () => {
  const roomy = facts({ icons: true, live: true, atWork: 2, busy: true, presence: "2 working · 3 helpers", asleep: true, badges: { chat: 3, notes: 0, due: 0, open: 0, jobs: { running: 1, failed: false } } });
  test("the Overview, who works, Messages, Schedule and Sleep are icons with their state, in that order", () => {
    const html = renderToStaticMarkup(createElement(HeaderIcons, { facts: roomy, overview: { open: true, docked: true, toggle: () => {} }, working: null, sleep: null, messages: createElement("i", { "data-at": "messages" }), jobs: createElement("i", { "data-at": "jobs" }) }));
    const at = ['aria-label="Overview: shown"', 'aria-label="Working now: 2 working · 3 helpers"', 'data-at="messages"', 'data-at="jobs"', 'aria-label="Sleep mode: on"'].map((s) => html.indexOf(s));
    expect(at.every((n) => n >= 0)).toBe(true);
    expect(at).toEqual(at.toSorted((a, b) => a - b));
    expect(html).toMatch(/data-badge="neutral"[^>]*>2</);
  });
  test("More holds the rest, and has no dot for what stands beside it", () => {
    const html = menu({ facts: roomy, overview: { open: true, docked: true, toggle: () => {} } });
    expect(entries(html)).toEqual(["tasks", "requests", "rename", "details", "delete"]);
    expect(html).not.toContain("data-more-dot");
  });
});

describe("without that room the header keeps four things beside the title", () => {
  test("Notes, Reminders, Files and tools, More; nothing else", async () => {
    expect(await shown(frame())).toEqual(["Chats", "Rename chat: Login page", "Notes: nothing new", "Reminders: none open", "Files and tools", "More"]);
  });
  test("the side panel says it is open by being pressed, under one fixed name", () => {
    expect(frame({ panel: { node: null, open: true, toggle: () => {} } })).toMatch(/aria-label="Files and tools"[^>]*aria-pressed="true"/);
  });
  test("a full view without a chat has More too (messages, jobs, sleep), without the chat's own entries", async () => {
    const html = frame({ title: "Tasks", onRename: undefined, chat: undefined });
    expect(await shown(html)).toContain("More");
    expect(entries(html)).toEqual(["working", "messages", "jobs", "tasks", "requests"]); // Sleep joins once its state is read
  });
  test("every shortcut is still on the page", () => {
    const html = frame();
    for (const k of ["Alt+Shift+C", "Alt+Shift+N", "Alt+Shift+R", "Alt+Shift+J", "Alt+Shift+W", "Meta+B Control+B"]) expect(html).toContain(`aria-keyshortcuts="${k}"`);
  });
});

describe("More", () => {
  test("holds the rest by name, in one order", () => {
    expect(entries(menu())).toEqual(["working", "messages", "jobs", "tasks", "requests", "sleep", "rename", "details", "delete"]);
    expect(menu()).toMatch(/role="menuitemradio" aria-checked="false" data-more="tasks"/);
  });
  test("a live chat adds Overview, with its state, and Open Work board; the menu renders them itself, so its arrow keys reach them", () => {
    const html = menu({ overview: { open: true, docked: true, toggle: () => {} }, openBoard: () => {} });
    expect(entries(html)).toEqual(["overview", "working", "messages", "jobs", "tasks", "requests", "sleep", "rename", "board", "details", "delete"]);
    expect(html).toContain('aria-label="Overview: shown"');
  });
  test("on a phone Notes, Reminders and Files and tools come first", () => {
    expect(entries(menu({ facts: facts({ phone: true }) })).slice(0, 4)).toEqual(["notes", "reminders", "files", "working"]);
  });
  test("an entry shows its state in words, and one dot when it has news", () => {
    const html = menu({ facts: facts({ badges: { chat: 3, notes: 0, due: 0, open: 0, jobs: { running: 0, failed: true } }, asleep: true }) });
    expect(html).toContain('aria-label="Messages: 3 unread"');
    expect(html).toContain('aria-label="Schedule: none running, last run failed"');
    expect(html).toContain('aria-label="Sleep mode: on"');
    expect(html.match(/data-more-dot="entry"/g)).toHaveLength(3);
    expect(html.match(/data-more-dot="button"/g)).toHaveLength(1);
    expect(html).toContain('aria-label="More: 3 unread messages, a job failed, sleep mode is on"');
  });
  test("the project beside the title has its picture, and only its words are cut", () => {
    const html = frame({ project: "a-very-long-project-name" });
    expect(html).toMatch(/lucide-folder-git[^"]*shrink-0[^>]*>.*?<\/svg><span class="min-w-0 truncate">a-very-long-project-name<\/span>/);
    expect(frame()).not.toContain("lucide-folder-git");
  });
  test("a state dot in a row is that state's picture; unread messages keep a dot", () => {
    const badges = { chat: 3, notes: 0, due: 1, open: 1, jobs: { running: 0, failed: true } };
    const html = menu({ facts: facts({ badges, phone: true, busy: true, presence: "1 working" }) });
    const row = (id: string) => html.slice(html.indexOf(`data-more="${id}"`)).split("</button>")[0]!;
    expect(row("reminders")).toMatch(/lucide-clock[^"]*text-tone-warning-fg/);
    expect(row("reminders")).not.toContain("lucide-triangle-alert");
    expect(row("jobs")).toContain("lucide-octagon-x");
    expect(row("working")).toContain('data-act="think"');
    expect(row("messages")).toContain("rounded-full bg-tone-info");
  });
  test("nothing to say, no dot", () => {
    expect(menu()).not.toContain("data-more-dot");
    expect(menu()).toContain('aria-label="More"');
  });
  test("the dot takes the worst tone; what the header itself shows on a wide screen does not light it", () => {
    const b = { chat: 1, notes: 2, due: 1, open: 1, jobs: { running: 0, failed: true } };
    expect(moreMarks(facts({ live: true, badges: b })).map((m) => m.id)).toEqual(["overview", "messages", "jobs"]);
    expect(moreMarks(facts({ badges: b, phone: true })).map((m) => m.id)).toEqual(["notes", "reminders", "messages", "jobs"]);
    expect(moreMarks(facts({ presence: "1 working", busy: true })).map((m) => m.id)).toEqual(["working"]);
    expect(moreLabel([])).toBe("More");
  });
  test("a hidden companion is his choice, not news: its entry is there, without a dot or a word on More", () => {
    const html = menu({ facts: facts({ companionAway: true }) });
    expect(entries(html)).toContain("companion");
    expect(html).not.toContain("data-more-dot");
    expect(html).toContain('aria-label="More"');
  });
});

describe("the title says what is being done when the chat's own says nothing", () => {
  const j = (title: string, over: Partial<Journey> = {}): Journey => ({ requestId: 1, title, asked: "", askedAt: 0, state: "working", steps: [], done: 0, total: 0, eta: null, waiting: [], events: [], updatedAt: 1, ...over });
  const chat = { cwd: "/w/shop", createdAt: "2026-12-23T01:00:00Z" };
  test("empty and generic titles", () => {
    for (const t of ["", "baru", "Lanjut", "halo", "halo!", "cek lagi", "test", "ok kerjakan", "/Users/a/plan.md", "Read /Users/a/handoff.md and carry out the plan", "~/x.md", "src/web/app.tsx"]) expect([t, isGenericTitle(t)]).toEqual([t, true]);
    for (const t of ["Login page", "baru: halaman login", "Kenapa build merah?", "Rilis 3.31.1", "Test the login page"]) expect([t, isGenericTitle(t)]).toEqual([t, false]);
  });
  test("the running request names a chat without a real title", () => {
    expect(headTitle({ ...chat, title: "baru" }, [j("Build the login page")])).toBe("Build the login page");
    expect(headTitle(chat, [j("Build the login page")])).toBe("Build the login page");
    expect(headTitle({ ...chat, title: "shop · 2026-12-23", titleRank: 4 }, [j("Build the login page")])).toBe("Build the login page");
  });
  test("a name he gave wins, a real title stays, and with nothing live nothing changes", () => {
    expect(headTitle({ ...chat, name: "baru", title: "baru" }, [j("Build the login page")])).toBeNull();
    expect(headTitle({ ...chat, title: "Payment page" }, [j("Build the login page")])).toBeNull();
    expect(headTitle({ ...chat, title: "baru" }, [])).toBeNull();
    expect(headTitle({ ...chat, title: "baru" }, [j("Done", { state: "done" })])).toBeNull();
  });
});
