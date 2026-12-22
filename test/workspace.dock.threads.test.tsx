import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ThreadMessages, ThreadRows, ThreadsBody, scopeText, type ManagerThread } from "../src/web/components/workspace.dock.threads.tsx";
import { DOCK_CARD_IDS, DOCK_CARD_TITLES } from "../src/web/lib/workspace.layout.ts";
import { orderCards } from "../src/web/lib/workspace.dock.order.ts";

// test-only fixtures
const thread = (over: Partial<ManagerThread> = {}): ManagerThread => ({ id: "T1", title: "Q", members: 2, paused: false, unread: 0, scope: "device", pair: "kambing ⇄ rusa@office", ...over });
const rows = (threads: ManagerThread[], openId: string | null = null) => renderToStaticMarkup(createElement(ThreadRows, { threads, openId, onOpen: () => {} }));

describe("Manager chats widget", () => {
  test("joins the registry with a title, and an older saved order still loads with it appended", () => {
    expect(DOCK_CARD_TITLES.threads).toBe("Manager chats");
    expect(DOCK_CARD_IDS.indexOf("threads")).toBeGreaterThan(DOCK_CARD_IDS.indexOf("files"));
    expect(orderCards(["files", "work", "team"])).toEqual(["files", "work", "team", "reminders", "nextup", "running", "browser", "session", "notes", "jobs", "learning", "threads", "telegram", "contacts"]);
  });
  test("a row shows the pair, the scope chip, an unread dot and Paused", () => {
    const out = rows([thread({ unread: 2, paused: true }), thread({ id: "T2", scope: "project", pair: "a ⇄ b" })]);
    expect(out).toContain("kambing and rusa on office");
    expect(out).toContain("Another computer");
    expect(out).toContain("Another project");
    expect(out).not.toContain("Cross-");
    expect(out).toContain('aria-label="2 unread"');
    expect(out).toContain("Paused after 20 messages");
    expect(out).not.toContain("turns");
    expect(scopeText({ scope: "project" })).toBe("Another project");
  });
  test("a 200-character title and pair stay bounded by width", () => {
    const long = "x".repeat(200);
    const out = rows([thread({ pair: long, title: long })]);
    expect(out.match(new RegExp(`<span class="min-w-0 truncate[^"]*">${long}</span>`))).not.toBeNull();
    expect(out).toMatch(new RegExp(`<span class="w-full min-w-0 truncate">${long}</span>`));
  });
  test("a row is a 44 px target under sm, and a thread without a pair falls back to its title", () => {
    const out = rows([thread({ pair: undefined, title: "Plan" })]);
    expect(out).toContain("max-sm:min-h-11");
    expect(out).toContain(">Plan<");
  });
  test("text from another device is escaped, and the owner's own post carries an Owner chip", () => {
    const view = { thread: { id: "T1", title: "Q", paused: false, members: [] }, messages: [
      { id: "1", at: 1, mine: false, read: true, label: "linked device #A1B2 named \"x\", manager y", text: "<img src=x onerror=alert(1)>" },
      { id: "2", at: 2, mine: true, read: true, label: "this device's owner", text: "ok" },
    ] };
    const out = renderToStaticMarkup(createElement(ThreadMessages, { view }));
    expect(out).not.toContain("<img");
    expect(out).toContain("&lt;img");
    expect(out).toContain(">Owner<");
  });
  test("lists 5 chats, then Show more (N left) and See all in the Inbox; 5 or fewer have neither", () => {
    const many = Array.from({ length: 7 }, (_, i) => thread({ id: `T${i}`, pair: `a${i} ⇄ b${i}` }));
    const out = rows(many);
    expect(out.match(/aria-expanded/g)?.length).toBe(5);
    expect(out).toContain("Show more (2 left)");
    expect(out).toMatch(/<a href="#\/inbox\?show=managers"[^>]*>See all<\/a>/);
    const few = rows(many.slice(0, 5));
    expect(few).not.toContain("Show more");
    expect(few).not.toContain("See all");
  });
  test("before the first answer it says it is loading", () => {
    expect(renderToStaticMarkup(createElement(ThreadsBody))).toContain("Loading…");
  });
});
