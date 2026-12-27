import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ContactRows, splitContacts } from "../src/web/components/workspace.dock.contacts.tsx";
import { friendsOnline, openTalks, peopleMeta, PeoplePanel, TalkParts, TalkRows } from "../src/web/components/workspace.dock.people.tsx";
import type { Conversation } from "../src/web/lib/inbox.conversations.ts";
import type { PeerContact } from "../src/web/lib/peers.client.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";

// test-only fixtures
const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const talk = (id: string, over: Partial<Conversation> = {}): Conversation => ({
  id: `t:${id}`, kind: "thread", title: id, detail: "2 members", lastAt: NOW, unread: 0, waiting: 0, paused: false, muted: false, group: "friend",
  people: [{ name: "Kambing", animal: "goat", device: "Office Mac", project: "gudang" }], ask: null, desk: null,
  last: { text: "The stock is ready", who: { name: "Kambing", animal: null, device: "Office Mac", project: null }, mine: false, auto: false }, ...over,
});
const contact = (name: string, over: Partial<PeerContact> = {}): PeerContact => ({
  deviceId: name, tag: "A1B2", name, trust: "contact", blocked: false, lastSeen: null, online: false, state: "active", via: null, perms: { directory: true, call: true, projects: null }, projects: [], ...over,
});
const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
const rows = (talks: Conversation[]) => renderToStaticMarkup(createElement(TalkRows, { talks }));

describe("People", () => {
  test("only talks that are unread or wait for the owner, the waiting ones first", () => {
    const talks = [talk("quiet"), talk("new", { unread: 2 }), talk("asks", { waiting: 1, ask: "Send the numbers", lastAt: NOW - HOUR })];
    expect(openTalks(talks).map((t) => t.title)).toEqual(["asks", "new"]);
    expect(peopleMeta(openTalks(talks), [])).toBe("1 waits for you · 2 unread");
    expect(peopleMeta([], [contact("Sari", { state: "pending" })])).toBe("1 waits for you");
    expect(peopleMeta([], [])).toBe("Nothing new");
  });
  test("a row names people as the owner knows them, with when and what", () => {
    const out = rows([talk("claude-manager 5", { unread: 2 })]);
    expect(text(out)).toContain("Kambing · Office Mac");
    expect(text(out)).toContain("Kambing: The stock is ready");
    expect(out).toContain('aria-label="2 unread"');
    expect(out).toContain("<time ");
    expect(out).not.toContain("claude-manager 5");
    expect(out).toContain('href="#/inbox?c=t%3Aclaude-manager+5"');
    expect(rows([talk("x", { waiting: 1, ask: "Send the numbers" })])).toMatch(/text-tone-warning-fg">.*Asks: Send the numbers</);
  });
  test("a stopped talk with another device asks to go on and says why; one between managers here only stopped", () => {
    expect(rows([talk("x", { paused: true, why: "loop" })])).toMatch(/text-tone-warning-fg">.*Stopped after 40 automatic messages\. Continue\?</);
    const here = talk("y", { paused: true, why: "loop", group: "local" });
    expect(rows([here])).toMatch(/text-muted-foreground"><span data-act="paused".*<\/svg><\/span>Kambing · stopped</);
    expect(peopleMeta(openTalks([here]), [])).toBe("Nothing new");
  });
  test("a waiting line wears the bell, a stopped one the pause bars, others nothing", () => {
    const marks = (t: Conversation) => [...rows([t]).matchAll(/data-act="(\w+)" data-still="true"/g)].map((m) => m[1]);
    expect(marks(talk("x", { waiting: 1, ask: "Send the numbers" }))).toEqual(["you"]);
    expect(marks(talk("x", { paused: true, why: "loop" }))).toEqual(["paused"]);
    expect(marks(talk("y", { paused: true, group: "local" }))).toEqual(["paused"]);
    expect(marks(talk("z"))).toEqual([]);
  });
  test("a private chat with a person opens over the chat, not in the Inbox", () => {
    const out = rows([talk("Budi", { id: "p:d1", kind: "person", group: "person", people: [], title: "Budi", unread: 1 })]);
    expect(out).toMatch(/<button type="button"[^>]*>/);
    expect(out).not.toContain("href=");
  });
  test("text from another device stays text", () => {
    expect(rows([talk("x", { people: [], title: "<b>x</b>" })])).not.toContain("<b>");
  });
  test("who asks to join, who is online and who was here in the last day show; the rest waits behind \"others\"", () => {
    const { near, others } = splitContacts([
      contact("Eko", { lastSeen: NOW - 6 * 24 * HOUR }), contact("Andi", { lastSeen: NOW - 2 * HOUR }), contact("Mac", { trust: "mine", online: true }), contact("Dewi"),
      contact("Budi", { online: true }), contact("Sari", { state: "pending" }),
    ], NOW);
    expect(near.map((c) => c.name)).toEqual(["Sari", "Mac", "Budi", "Andi"]);
    expect(others.map((c) => c.name)).toEqual(["Eko", "Dewi"]);
  });
  describe("where one part ends and the next begins (T-1908)", () => {
    const rowsOfContacts = (list: PeerContact[]) => list.length > 0 && createElement(ContactRows, { contacts: list, now: NOW, busy: false, onAct: () => {} });
    const parts = (talks: Conversation[], others: PeerContact[], asking: PeerContact[] = []) =>
      renderToStaticMarkup(createElement(TalkParts, { talks, now: NOW, others: rowsOfContacts(others), asking: rowsOfContacts(asking) }));
    const box = /<div role="group" aria-label="Contacts" class="[^"]*rounded-lg border[^"]*"><p class="[^"]*border-b bg-muted [^"]*"><span [^>]*><svg [^>]*lucide-users[^>]*aria-hidden="true"[^>]*>(?:(?!<\/svg>).)*<\/svg><span title="Contacts"[^>]*>Contacts<\/span><\/span><\/p>/;
    const chat = talk("Stock talk", { group: "friend", people: [] });
    const online = contact("Budi", { online: true });
    test("contacts stand in their own box inside the talks with people, with or without chats; no contacts, no box", () => {
      const both = parts([chat], [online]);
      expect(both).toMatch(box);
      expect(both).toMatch(/^<section aria-label="Talks with people"/);
      expect(both.indexOf("Stock talk")).toBeLessThan(both.search(box));
      expect(both.search(box)).toBeLessThan(both.indexOf("Budi"));
      expect(parts([], [online])).toMatch(box);
      expect(parts([chat], [])).not.toContain('role="group"');
    });
    test("who asks to join stays first in the part, without a box", () => {
      const out = parts([chat], [], [contact("Sari", { state: "pending" })]);
      expect(out).not.toMatch(box);
      expect(out).toMatch(/<\/h3><div|<\/h3><ul aria-label="Contacts"/);
      expect(out.indexOf("Sari")).toBeLessThan(out.indexOf("Stock talk"));
    });
    test("the chat parts have their icon before the heading's words", () => {
      const out = parts([chat, talk("Between", { group: "mine" })], []);
      for (const [icon, words] of [["message-square", "Talks with people"], ["messages-square", "Talks between managers"]]) {
        expect(out).toMatch(new RegExp(`<h3 [^>]*><svg [^>]*lucide-${icon} [^>]*aria-hidden="true"[^>]*>(?:(?!</svg>).)*</svg><span class="min-w-0 truncate">${words}</span></h3>`));
      }
    });
    test("parts are sibling sections, and every one after the first starts with a line", () => {
      const out = parts([chat, talk("Between", { group: "mine" })], []);
      expect(out).toMatch(/^<section .*<\/section><section .*<\/section>$/);
      const panel = renderToStaticMarkup(createElement(PeoplePanel));
      closeManagersSocket(); // a static render opens it and nothing else would close it
      expect(panel).toContain('class="flex min-w-0 flex-col gap-4 [&amp;&gt;section+section]:border-t [&amp;&gt;section+section]:pt-4"');
    });
  });
  test("a friend online is worth one line; the owner's own devices are no news", () => {
    expect(friendsOnline([contact("Mac", { trust: "mine", online: true })])).toBe("");
    expect(friendsOnline([contact("Budi", { online: true })])).toBe("Budi online");
    expect(friendsOnline([contact("Budi", { online: true }), contact("Ani", { online: true }), contact("X", { online: true, blocked: true })])).toBe("2 online");
  });
});
