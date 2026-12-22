import { describe, expect, test } from "bun:test";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChatSummary } from "../src/people/people.types.ts";
import { InboxRows } from "../src/web/components/inbox.list.tsx";
import { onScreen, rankCards } from "../src/web/components/peer.notice.tsx";
import { freshChats, PeopleCardView, type PeopleCard } from "../src/web/components/people.notice.tsx";
import { peopleRows, personOf } from "../src/web/lib/inbox.conversations.ts";
import { filterRows, needsCount, searchRows } from "../src/web/lib/inbox.view.ts";
import { CHAT_NOTICE, notifyChat, type SystemDeps } from "../src/web/lib/peer.system.ts";
import { chatFrame } from "../src/web/lib/people.use.ts";

// Where the chat between people shows up: the Inbox, and the card for a new message.

const NOW = new Date(2026, 11, 22, 18, 0).getTime();
const chat = (o: Partial<ChatSummary> = {}): ChatSummary => ({ device: "d1", name: "Nabila", nickname: null, link: "linked", ready: "ready", caps: ["text", "file"], online: false, lastSeen: null, muted: false, keep: 0, unread: 0, last: null, ...o });
const said = (text: string, at = NOW, o: Partial<NonNullable<ChatSummary["last"]>> = {}): NonNullable<ChatSummary["last"]> => ({ seq: at, at, mine: false, kind: "msg", text, fileName: null, state: null, ...o });

describe("Inbox", () => {
  const rows = peopleRows([chat({ unread: 2, last: said("<b>hi</b>") }), chat({ device: "d2", name: "Budi" })]);
  test("a chat with messages is under All and Chat, a contact nobody wrote to only under Chat", () => {
    expect(filterRows(rows, "all").map((r) => r.id)).toEqual(["p:d1"]);
    expect(filterRows(rows, "chat").map((r) => r.id)).toEqual(["p:d1", "p:d2"]);
    for (const f of ["needs", "friends", "managers", "telegram"] as const) expect(filterRows(rows, f)).toEqual([]);
    expect(needsCount(rows)).toBe(0);
    expect(searchRows(rows, "budi").map((r) => r.id)).toEqual(["p:d2"]);
  });
  test("its row says that it is private, is kept out of page snapshots and shows text as text", () => {
    const html = renderToStaticMarkup(h(InboxRows, { items: filterRows(rows, "all"), show: "all" }));
    expect(html).toContain('<li data-drive="private"');
    expect(html).toContain('aria-label="Private: your managers don&#x27;t see this"');
    expect(html).toContain("Nabila: &lt;b&gt;hi&lt;/b&gt;");
    expect(html).toContain('href="#/inbox?c=p%3Ad1"');
  });
  test("the address names the person", () => {
    expect(personOf("p:d1")).toBe("d1");
    expect([personOf("t:x"), personOf("p:"), personOf(null)]).toEqual([null, null, null]);
  });
});

describe("a new message", () => {
  test("only what came in since the last look: not on opening the page, not own, muted, read or unchanged ones", () => {
    const old = chat({ unread: 1, last: said("a", 1) });
    expect(freshChats(null, [old])).toEqual([]);
    expect(freshChats([old], [old])).toEqual([]);
    expect(freshChats([old], [chat({ unread: 2, last: said("b", 2) })]).map((c) => c.device)).toEqual(["d1"]);
    expect(freshChats([], [chat({ unread: 1, last: said("b", 2) })])).toHaveLength(1);
    expect(freshChats([old], [chat({ unread: 1, last: said("b", 2, { mine: true, state: "sent" }) })])).toEqual([]);
    expect(freshChats([old], [chat({ unread: 2, muted: true, last: said("b", 2) })])).toEqual([]);
    expect(freshChats([old], [chat({ unread: 0, last: said("b", 2) })])).toEqual([]);
    expect(freshChats([old], [chat({ unread: 1, last: said("", 2, { kind: "deleted" }) })])).toEqual([]);
  });
  test("the order of arrival counts, not the writer's clock: one that runs behind, or a late message, gets its card", () => {
    const mine = chat({ last: said("mine", 1000, { seq: 7, mine: true }) });
    expect(freshChats([mine], [chat({ unread: 1, last: said("their clock is behind", 400, { seq: 8 }) })])).toHaveLength(1);
    expect(freshChats([mine], [chat({ unread: 1, last: said("same moment", 1000, { seq: 8 }) })])).toHaveLength(1);
    expect(freshChats([chat({ unread: 2, last: said("b", 400, { seq: 8 }) })], [chat({ unread: 1, last: said("a", 1000, { seq: 7 }) })])).toEqual([]); // the newer one was deleted
  });
  const card: PeopleCard = { chat: chat({ unread: 3, last: said("see you <i>there</i>") }), seq: 1 };
  const view = (showText: boolean, o = {}) => renderToStaticMarkup(h(PeopleCardView, { card, showText, now: NOW, replying: false, draft: "", busy: false, done: false, error: null, onReply() {}, onDraft() {}, onSend() {}, onOpen() {}, onClose() {}, ...o }));
  test("the card says who, shows plain text only when allowed, and is private", () => {
    const out = view(true);
    expect(out).toContain('data-drive="private"');
    expect(out).toContain("New message from Nabila");
    expect(out).toContain("see you &lt;i&gt;there&lt;/i&gt;");
    expect(out).toContain("3 new messages");
    expect(view(false)).not.toContain("see you");
    expect(view(false)).toContain("New message from Nabila");
    expect(view(true, { replying: true })).toContain('aria-label="Reply to Nabila"');
  });
  test("people's and managers' cards share one stack: newest on top, three at most, one per person", () => {
    const ranks = new Map();
    rankCards(ranks, [{ thread: "a", seq: 1 }]);
    rankCards(ranks, [{ thread: "a", seq: 1 }, { thread: "p:d1", seq: 1 }]);
    const again = rankCards(ranks, [{ thread: "a", seq: 1 }, { thread: "p:d1", seq: 1 }, { thread: "b", seq: 2 }]);
    expect(again.map((c) => c.seq)).toEqual([1, 2, 3]);
    const later = rankCards(ranks, [{ thread: "a", seq: 1 }, { thread: "p:d1", seq: 2 }, { thread: "b", seq: 2 }, { thread: "p:d2", seq: 3 }]);
    expect(later.map((c) => c.seq)).toEqual([1, 4, 3, 5]); // the person's second message moves their one card up
    expect([...onScreen(later, null)].sort()).toEqual(["b", "p:d1", "p:d2"]);
  });
  test("the browser's own notification names nobody, comes once, and never while the tab is in front", async () => {
    const kept = new Map<string, string>();
    const shown: [string, NotificationOptions][] = [];
    const deps = (front: boolean): SystemDeps => ({ front: () => front, permission: () => "granted", prefs: () => ({ popup: true, system: true, text: true }), storage: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, v) }, wait: async () => {}, show: (t, o) => void shown.push([t, o]), icon: () => undefined, go() {} });
    expect(await notifyChat("d1", 1, deps(true))).toBe(false);
    expect(await notifyChat("d1", 1, deps(false))).toBe(false); // the tab in front had it
    expect(await notifyChat("d1", 2, deps(false))).toBe(true);
    expect(await notifyChat("d1", 2, deps(false))).toBe(false);
    expect(shown).toHaveLength(1);
    expect(shown[0]![0]).toBe(CHAT_NOTICE);
    expect(JSON.stringify(shown[0]![1])).not.toContain("Nabila");
  });
  test("only a well-formed event counts", () => {
    expect(chatFrame({ type: "peopleChat", sound: true, port: 1, at: 1 })).toBe(true);
    expect([null, {}, { type: "voice" }, { type: "peopleChat" }].map(chatFrame)).toEqual([false, false, false, false]);
  });
});
