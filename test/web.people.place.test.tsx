import { describe, expect, test } from "bun:test";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChatSummary, MessageView } from "../src/people/people.types.ts";
import { dodgeControls, leavesRoom } from "../src/web/components/companion.layer.tsx";
import { DockTile } from "../src/web/components/workspace.dock.tile.tsx";
import { SidePanel } from "../src/web/components/side.panel.tsx";
import { PeopleList }from"../src/web/components/people.list.tsx";
import { PeopleThread } from "../src/web/components/people.thread.tsx";
import { PeopleStore } from "../src/web/lib/people.store.ts";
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

describe("the floating robot", () => {
  const size = 84;
  const at = (s: { right: number; bottom: number }, vw: number, vh: number) => ({ x: vw - s.right - size, y: vh - s.bottom - size });
  test("steps out of a floating or docked panel, to the place next to it", () => {
    for (const panel of [{ x: 1044, y: 56, w: 380, h: 560 }, { x: 1060, y: 48, w: 380, h: 852 }]) {
      expect(leavesRoom(panel, size, 1440)).toBe(true);
      const s = dodgeControls({ right: 24, bottom: 400 }, size, 1440, 900, { x: 0, y: 0, w: 1440, h: 900 }, [panel]);
      const p = at(s, 1440, 900);
      expect(p.x + size <= panel.x || p.y >= panel.y + panel.h || p.y + size <= panel.y).toBe(true);
    }
  });
  test("a sheet over the whole phone leaves no room beside it", () => {
    expect(leavesRoom({ x: 0, y: 48, w: 390, h: 796 }, 60, 390)).toBe(false);
  });
  test("bubbles and list rows are marked for it, and the box is never covered", async () => {
    const msg: MessageView = { id: "m1", mine: false, seq: 1, at: NOW, kind: "msg", text: "hi", quote: null, file: null, state: null };
    const api = { list: async () => ({ chats: [chat({ last: said("hi") })], unread: 0, settings: { receipts: true } }), open: async () => ({ chat: chat(), messages: [msg], more: false, firstUnread: null }) };
    const store = new PeopleStore(api as never, (() => () => {}) as never);
    store.watch("d1");
    await Bun.sleep(1);
    const html = renderToStaticMarkup(h(PeopleThread, { device: "d1", store }));
    expect(html).toMatch(/data-bubble="theirs" data-companion-row=""/);
    expect(html).toContain('data-companion-row="never"');
    expect(renderToStaticMarkup(h(PeopleList, { onOpen() {}, inviteHref: "", codeHref: "", store }))).toMatch(/data-people-row="d1"[^>]*data-companion-row=""/);
  });
});

describe("the Overview", () => {
  test("its drawer's head is where the avatar rests, the words only as wide as they are", () => {
    const html = renderToStaticMarkup(h(SidePanel, { open: true, title: "Overview", onClose() {}, children: null }));
    expect(html).toContain('<header data-companion-rest=""');
    expect(html).toMatch(/<h2 [^>]*class="w-fit max-w-full/);
  });
  test("a closed tile may be covered as a last resort, an open card's header may not", () => {
    const tile = (open: boolean) => renderToStaticMarkup(h(DockTile, { id: "work", title: "Work", fact: "1 step", open, wide: open, onToggle() {}, children: null }));
    expect(tile(false)).toMatch(/<summary data-companion-row=""/);
    expect(tile(true)).not.toContain("data-companion-row");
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
  const view = (showText: boolean, o = {}) => renderToStaticMarkup(h(PeopleCardView, { card, showText, now: NOW, replying: false, draft: "", busy: false, done: false, error: null, onReply() {}, onDraft() {}, onSend() {}, onOpen() {}, onClose() {}, onBlock() {}, ...o }));
  test("the card says who, shows plain text only when allowed, and is private", () => {
    const out = view(true);
    expect(out).toContain('data-drive="private"');
    expect(out).toContain("New message from Nabila");
    expect(out).toContain("see you &lt;i&gt;there&lt;/i&gt;");
    expect(out).toContain("3 new messages");
    expect(view(false)).not.toContain("see you");
    expect(view(false)).toContain("New message from Nabila");
    expect(view(true, { replying: true })).toContain('aria-label="Reply to Nabila"');
    // The face in the slot, all the rest in the one column, then the cross.
    expect(out).toMatch(/<span class="flex size-6 shrink-0 items-center justify-center"><span[^>]*data-people-face=""[^>]*>[^<]*<\/span><\/span><div class="min-w-0 flex-1 pt-0.5 [^"]*"><header>.*<\/div><button[^>]*aria-label="Dismiss notice"[^>]*>(?:(?!<\/button>).)*<\/button><\/section>$/);
  });
  test("someone joined: the card says it once, with Say hello and Block, whether or not texts show", () => {
    const joined: PeopleCard = { chat: chat({ unread: 1, last: said("Nabila", NOW, { kind: "joined" }) }), seq: 1 };
    for (const show of [true, false]) {
      const out = view(show, { card: joined });
      expect(out).toContain("Nabila joined with your code.");
      expect(out).toContain(">Say hello<");
      expect(out).toContain(">Block<");
      for (const gone of ["New message from", ">Reply<", ">Open<", "text is hidden"]) expect(out).not.toContain(gone);
    }
    expect(freshChats([], [joined.chat])).toHaveLength(1);
  });
  test("the card's buttons are small and outlined, Block keeps the danger colour; a phone gets 44px targets", () => {
    const joined: PeopleCard = { chat: chat({ unread: 1, last: said("Nabila", NOW, { kind: "joined" }) }), seq: 1 };
    for (const out of [view(true), view(true, { card: joined })]) {
      const all = out.match(/<button[^>]*>/g)!;
      expect(all).toHaveLength(3);
      for (const b of all) expect(b).toContain("max-sm:min-h-11");
      for (const b of all.slice(0, -1)) expect(b).toContain('data-variant="outline" data-size="xs"');
    }
    expect(view(true, { card: joined })).toMatch(/text-tone-danger-fg[^>]*>Block</);
  });
  test("people's and managers' cards share one stack: newest on top, two at most, one per person", () => {
    const ranks = new Map();
    rankCards(ranks, [{ thread: "a", seq: 1 }]);
    rankCards(ranks, [{ thread: "a", seq: 1 }, { thread: "p:d1", seq: 1 }]);
    const again = rankCards(ranks, [{ thread: "a", seq: 1 }, { thread: "p:d1", seq: 1 }, { thread: "b", seq: 2 }]);
    expect(again.map((c) => c.seq)).toEqual([1, 2, 3]);
    const later = rankCards(ranks, [{ thread: "a", seq: 1 }, { thread: "p:d1", seq: 2 }, { thread: "b", seq: 2 }, { thread: "p:d2", seq: 3 }]);
    expect(later.map((c) => c.seq)).toEqual([1, 4, 3, 5]); // the person's second message moves their one card up
    expect([...onScreen(later, null)].sort()).toEqual(["p:d1", "p:d2"]);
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
