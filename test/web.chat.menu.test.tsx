// F4, F5, F9, F27, C12: one menu for a chat wherever it is, two words for tidying up, and a quote that leads back to its place.
import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { ArchivedRow } from "../src/web/components/workspace.archived.tsx";
import { OlderChoices } from "../src/web/components/workspace.cleanup.tsx";
import { WorkspaceFrame } from "../src/web/components/workspace.frame.tsx";
import { SentText } from "../src/web/components/pointing.chip.tsx";
import { SidebarMenus } from "../src/web/components/workspace.projects.menus.tsx";
import { WorkspaceRail } from "../src/web/components/workspace.rail.tsx";
import { spanOf } from "../src/web/lib/chat.found.ts";
import { parseLocate } from "../src/web/lib/chat.locate.ts";
import { askMessage, CHAT_QUOTE_INTRO, splitQuote } from "../src/web/lib/selection.actions.ts";
import { MORE_SHORTCUTS } from "../src/web/lib/shortcuts.ts";
import { taskOf } from "../src/web/lib/tasks.route.ts";
import { archivedText } from "../src/web/lib/workspace.chats.use.ts";
import { keepNames, readNames, type ChatPick } from "../src/web/lib/workspace.recents.ts";
import { buildSidebar, NO_FILTERS } from "../src/web/lib/workspace.sidebar.model.ts";
import { emptySidebar } from "../src/web/lib/workspace.sidebar.ops.ts";
import { createSidebarSync } from "../src/web/lib/workspace.sidebar.sync.ts";

const noop = () => {};
const root = { id: "/p/api", name: "api", path_display: "/p/api" };
const mgr = (id: string, over: Partial<ManagerRow> = {}): ManagerRow => ({ id, cwd: "/p/api", status: "waiting", exit: null, title: `Chat ${id}`, createdAt: "2026-12-20T01:00:00Z", lastEventAt: "2026-12-20T02:00:00Z", ...over }) as ManagerRow;
const past = { sessionId: "old", title: "Old talk", cwd: null, lastTs: "2020-01-01T00:00:00Z", agent: "claude", continueOptions: ["resume"], workspace: true };
const rail = (over: object = {}) => renderToStaticMarkup(createElement(WorkspaceRail, {
  roots: [root], root, chatId: undefined, onNavigate: noop, onFolder: noop, recents: { live: [mgr("a"), mgr("b")], all: [mgr("a"), mgr("b")], past: [past], loaded: true, more: false, loadMore: noop }, ...over,
} as never));
const header = (over: object = {}) => renderToStaticMarkup(createElement(WorkspaceFrame, {
  rail: () => null, title: "Login page", newChatHref: "#/workspace", open: false, setOpen: noop, onRename: noop, children: null,
  chat: { details: "#/managers/a", pinned: false, onPin: noop, unread: false, onMark: noop, onArchive: noop, onDelete: noop }, ...over,
} as never));
const rowOf = (html: string, id: string) => { const at = html.indexOf(`data-chat-row="${id}"`); return at < 0 ? "" : html.slice(at, html.indexOf("</li>", at)); };
/** The entries of the chat menu in `html`, by id, in order. */
const entries = (html: string): string[] => { const at = html.indexOf("data-chat-menu"); return at < 0 ? [] : [...html.slice(at).matchAll(/data-more="([\w-]+)"/g)].map((m) => m[1]!); };
const ORDER = ["rename", "pin", "mark", "up", "down", "select", "restore", "archive", "delete", "board", "details"];
const text = (html: string) => html.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|");

describe("F4 one menu for a chat", () => {
  test("the header, an open chat, an earlier one and an archived one all draw the same menu, each with what it can do there", () => {
    const html = rail();
    expect(entries(header())).toEqual(["rename", "pin", "mark", "archive", "delete", "details"]);
    expect(entries(rowOf(html, "a"))).toEqual(["rename", "pin", "mark", "up", "down", "select", "archive", "delete", "board", "details"]);
    expect(entries(rowOf(html, "old"))).toEqual(["rename", "select", "archive", "delete"]);
    const kept = renderToStaticMarkup(createElement(ArchivedRow, { title: "Kept", lastTs: null, onRestore: noop, onDelete: noop }));
    expect(entries(kept)).toEqual(["restore", "delete"]);
    for (const list of [entries(header()), entries(rowOf(html, "a")), entries(rowOf(html, "old")), entries(kept)]) expect(list).toEqual(ORDER.filter((x) => list.includes(x)));
  });
  test("what cannot be done is left out: a read-only page changes nothing, a page without a chat has no chat menu", () => {
    const html = rail({ onFolder: undefined });
    expect(entries(rowOf(html, "a"))).toEqual(["board", "details"]);
    expect(rowOf(html, "old")).not.toContain("aria-haspopup=\"menu\"");
    expect(html).not.toContain("Archive older chats…");
    expect(header({ onRename: undefined, chat: undefined })).not.toContain("data-chat-menu");
  });
  test("a working chat is not deleted, and the menu says why, in the header too", () => {
    const html = header({ chat: { onDelete: noop, block: "It is working. Stop it first." } });
    expect(html).toMatch(/<button[^>]*data-more="delete"[^>]*disabled=""[^>]*>.*Delete for good.*Stop it first/);
  });
  test("a pin made in one copy of the sidebar document shows in the other", async () => {
    const seen: string[][] = [];
    const saved = globalThis.fetch;
    globalThis.fetch = (async () => Response.json({ doc: { ...emptySidebar(), pinnedChats: ["x"] }, etag: "e9" })) as never;
    try {
      const other = createSidebarSync({ onDoc: (d) => seen.push(d.pinnedChats), onError: noop });
      other.adopt({ doc: { ...emptySidebar(), pinnedChats: ["a"] }, etag: "e2" });
      await Bun.sleep(1);
      expect(seen).toEqual([["a"]]);
    } finally { globalThis.fetch = saved; }
  });
});

describe("F5 two words: Archive, Delete for good", () => {
  test("the chat list uses no other word for it", () => {
    const words = text(rail() + header());
    expect(words).not.toMatch(/\|(Clear|Clean up…?|Clean up now|Remove|Empty archive|Delete|Minimize chat)\|/);
    for (const w of ["Archive", "Archive all", "Archive older chats…", "Delete for good"]) expect(words).toContain(`|${w}|`);
  });
  test("every question before a delete says it cannot come back", () => {
    expect(header()).toContain("cannot come back");
    expect(rowOf(rail(), "a")).toContain("cannot come back");
  });
  test("Archive older chats says which ones, his own names first, and how many more", () => {
    const p = { stale: { 7: 5, 30: 0 }, sample: { 7: [{ id: "s1", title: "Fix login" }, { id: "s2", title: "Payment" }], 30: [] }, archived: 0 };
    const html = renderToStaticMarkup(createElement(OlderChoices, { preview: p, names: { s2: "Paying" }, busy: false, onPick: noop }));
    expect(html).toContain("“Fix login”, “Paying” and 3 more");
    expect(html).toContain("5 chats");
    expect(html.match(/disabled=""/g)).toHaveLength(1); // nothing older than 30 days: that choice is off
  });
  test("the line after an archive says when Claude stops working in a chat", () => {
    const pick = (id: string, busy?: true): ChatPick => ({ id, live: true, sessionId: id, busy });
    expect(archivedText([pick("a")])).toBe("Archived 1 chat.");
    expect(archivedText([pick("a", true)])).toBe("Archived 1 chat. Claude stops working in it.");
    expect(archivedText([pick("a", true), pick("b")])).toBe("Archived 2 chats. Claude stops working in 1 of them.");
  });
  test("an archived chat keeps the name he gave it, for when it comes back later", () => {
    const m = new Map<string, string>();
    const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
    keepNames([{ id: "a", live: true, sessionId: "s1", name: "Shop" }, { id: "b", live: true, sessionId: "s2", title: "Not his" }], store);
    expect(readNames(store)).toEqual({ s1: "Shop" });
  });
});

describe("F9 no minimised chats", () => {
  test("no entry, no row under the chat, no shortcut", () => {
    expect(header({ minimize: noop, tray: "TRAY" })).not.toMatch(/inimize|TRAY/);
    expect(MORE_SHORTCUTS.map((s) => s.what)).not.toContain("Minimize the chat");
  });
});

describe("F27 ask only before what cannot come back", () => {
  const items = (menu: object) => {
    const model = buildSidebar({ roots: [root], doc: emptySidebar(), managers: [], titleOf: () => "", sort: "manual", filters: NO_FILTERS, query: "", now: 0 });
    const m = "node" in menu ? { ...menu, node: model.flat[0]! } : menu;
    return (SidebarMenus({ menu: m, doc: emptySidebar(), model, editable: true, setMenu: noop, apply: noop, onReorder: noop, worktree: null, onRemoveWorktree: noop, onHidden: noop, onRemoveProject: noop, onNewChat: noop, onNewGroup: noop, onRename: noop, onDelete: noop, onClosed: noop } as never) as unknown as { props: { items: { id: string; label: string }[] } }).props.items;
  };
  test("taking a project off the list and deleting a group happen at once (Undo follows); removing worktrees asks", async () => {
    expect(items({ kind: "project", at: { x: 0, y: 0 }, node: null }).find((i) => i.id === "forget")!.label).toBe("Remove from Workspace");
    expect(items({ kind: "group", at: { x: 0, y: 0 }, g: { group: { id: "g", name: "G", color: "gray" }, projects: [] } }).find((i) => i.id === "delete")!.label).toBe("Delete group");
    const html = rail();
    expect(html).toContain("Remove finished worktrees…");
    expect(html).toContain("This deletes the folders of worktrees");
    expect(html).not.toContain("Delete the group");
  });
});

describe("C12 a question about a part of the chat", () => {
  const asked = `About this part of our chat:\n> The build is red\n>\n> because of the login page test\n\nWhy that test?`;
  test("the message carries the quote and the question, and is read back into both", () => {
    expect(askMessage("The build is red\n\nbecause of the login page test", "Why that test?", CHAT_QUOTE_INTRO)).toBe(asked);
    expect(splitQuote(asked)).toEqual({ quote: "The build is red\n\nbecause of the login page test", find: "because of the login page test", rest: "Why that test?" });
    expect(splitQuote("> just a quote")).toBeNull();
    expect(splitQuote("About this:\n> from a terminal")).toBeNull();
    expect([...splitQuote(`About this part of our chat:\n> ${"🙂".repeat(300)}`)!.find]).toHaveLength(160); // never cut through a character
  });
  test("the sent bubble shows the quote apart from the words; only the Workspace can go back to it", () => {
    const bubble = () => renderToStaticMarkup(createElement(SentText, { text: asked, children: (w: string) => createElement("b", null, w) }));
    expect(bubble()).toContain("<b>Why that test?</b>");
    expect(bubble()).not.toContain("<button");
    const was = Object.getOwnPropertyDescriptor(globalThis, "location");
    Object.defineProperty(globalThis, "location", { configurable: true, value: { hash: "#/workspace?chat=a" } });
    try { expect(bubble()).toContain('aria-label="Go to what you quoted: The build is red'); } finally {
      if (was) Object.defineProperty(globalThis, "location", was); else Reflect.deleteProperty(globalThis, "location");
    }
  });
  test("its link names the question and the words, and finds them across the pieces of a formatted answer", () => {
    expect(parseLocate("quote:u-1/because of the login")).toEqual({ kind: "quote", asked: "u-1", words: "because of the login" } as never);
    expect(parseLocate("quote:u-1/")).toBeNull();
    expect(spanOf(["Red ", "because", " of the\n", "login page"], "because of the login")).toEqual({ from: [1, 0], to: [3, 4] });
    expect(spanOf(["nothing here"], "because")).toBeNull();
  });
});

test("a task link from a note opens its task, written either way", () => {
  const at = (q: string) => taskOf(new URLSearchParams(q));
  expect([at("task=42"), at("task=T-42"), at("task=x"), at("")]).toEqual([42, 42, null, null]);
});
