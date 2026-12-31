// The list of his Telegram conversations: the order, what a row says, the pages, and signing this computer out.
import { afterAll, afterEach, beforeAll, beforeEach, expect, setSystemTime, test } from "bun:test";
import { useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { ChatRow, ChatsState } from "../src/chats/chats.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { ChatsList, lastText, sortChats, type ReadyChats } from "../src/web/components/chats.list.tsx";
import type { ChatsApi } from "../src/web/lib/chats.client.ts";
import { ChatsStore, RESEND_FOR_MS } from "../src/web/lib/chats.store.ts";
import { FilesError } from "../src/web/lib/workspace.files.ts";
import { installTinyDom, markupOf, press, stubDialog, tinyBox } from "./tiny.dom.helpers.ts";

// test-only fixtures
const AT = new Date(2026, 11, 19, 14, 5).getTime();
const row = (id: string, o: Partial<ChatRow> = {}): ChatRow => ({ id, name: `Chat ${id}`, kind: "person", unread: 0, marked: false, muted: false, pinned: false, topics: false, canSend: true, avatar: null, web: `https://web.telegram.org/a/#${id}`, rev: 1, last: null, ...o });
const last = (o: Partial<NonNullable<ChatRow["last"]>> = {}): NonNullable<ChatRow["last"]> => ({ seq: 1, at: AT, mine: false, from: null, text: "hello", media: null, event: null, state: null, ...o });
const many = (n: number) => Array.from({ length: n }, (_, i) => row(String(i + 1), { last: last({ at: AT - i * 60_000 }) }));
const ready = (chats: ChatRow[], since: number | null = null): ReadyChats => ({ step: "ready", me: { id: "9", name: "Me" }, chats, unread: 0, since });

let answer: ChatsState | FilesError;
let refused: FilesError;
let unlinks = 0;
let unlink: () => Promise<ChatsState>;
let store: ChatsStore;
let box: HTMLElement;
let root: Root | null = null;
let opened: string[] = [];
/** The store's timers, in the test's hands. */
let waits: (() => void)[] = [];
let undo: (() => void)[] = [];
beforeAll(() => { undo = [installTinyDom(), stubDialog()]; });
afterAll(async () => { await Bun.sleep(20); for (const fn of undo.reverse()) fn(); });
beforeEach(() => {
  unlinks = 0; opened = []; waits = [];
  unlink = async () => ({ step: "unlinked", app: true, ended: false });
  store = new ChatsStore({ async state() { if (answer instanceof FilesError) throw answer; return answer; }, unlink() { unlinks++; return unlink(); },
    async page(id: string) { return { chat: row(id), messages: [], more: false, firstUnread: null }; }, async send() { throw refused; } } as unknown as ChatsApi, (() => () => {}) as never,
    { set: (fn) => waits.push(fn), clear: () => {} });
});
afterEach(() => { flushSync(() => root?.unmount()); root = null; setCurrentLang("en"); setSystemTime(); });

const mains = new Map<string, HTMLElement>();
function List({ size, current }: { size: number; current: string | null }) {
  const view = useSyncExternalStore(store.subscribe, store.snapshot);
  return view.state?.step === "ready" ? <ChatsList state={view.state} view={view} store={store} size={size} current={current} onOpen={(id) => opened.push(id)} mains={mains} /> : <p>gone</p>;
}
async function frame(next: typeof answer) { answer = next; await store.changed(); flushSync(() => {}); }
async function show(chats: ChatRow[], { size = 5, since = null as number | null, current = null as string | null } = {}) {
  await frame(ready(chats, since));
  box = tinyBox();
  root = createRoot(box);
  flushSync(() => root!.render(<List size={size} current={current} />));
}
const html = () => markupOf(box);
const ids = () => [...html().matchAll(/data-chat-row="([^"]+)"/g)].map((m) => m[1]);
const label = (id: string) => new RegExp(`aria-label="([^"]*)"[^>]*data-chat-row="${id}"`).exec(html())![1]!;
const click = (text: string) => flushSync(() => press(box, text));
const settle = async () => { await Bun.sleep(5); flushSync(() => {}); };

test("pinned first, then the newest message, a conversation without one last", () => {
  const chats = [row("a"), row("b", { last: last({ at: 5 }) }), row("c", { last: last({ at: 9 }) }), row("d", { pinned: true, last: last({ at: 1 }) }), row("e", { pinned: true, last: last({ at: 2 }) })];
  expect(sortChats(chats).map((c) => c.id)).toEqual(["e", "d", "c", "b", "a"]);
});

test("the last line, in both languages", () => {
  const says = () => [
    lastText({ kind: "person", last: last({ mine: true }) }), lastText({ kind: "self", last: last({ mine: true }) }), lastText({ kind: "group", last: last({ from: "Ana" }) }), lastText({ kind: "person", last: last({ from: "Ana" }) }),
    lastText({ kind: "group", last: last({ from: "Ana", text: "", media: "voice" }) }), lastText({ kind: "person", last: last({ text: "a\n b", media: "photo" }) }),
    lastText({ kind: "group", last: last({ from: "Ana", text: "", event: { what: "joined", who: "Budi", text: null, seconds: null } }) }), lastText({ kind: "person", last: null }),
  ];
  expect(says()).toEqual(["You: hello", "hello", "Ana: hello", "hello", "Ana: Voice message", "a b", "Budi joined", ""]);
  setCurrentLang("id");
  expect(says()).toEqual(["Anda: hello", "hello", "Ana: hello", "hello", "Ana: Pesan suara", "a b", "Budi bergabung", ""]);
});

test("a long sender leaves room for what was said", () => {
  const from = (name: string) => lastText({ kind: "group", last: last({ from: name }) });
  expect(["Rina Kusumawardhani Prabowo", "Budi Santoso", "Kusumawardhaningrumsari", "Ana Budi Citra Dewi"].map(from)).toEqual(["Rina: hello", "Budi Santoso: hello", "Kusumawardhanin…: hello", "Ana Budi Citra: hello"]);
});

test("a row says its name, unread number and last line, and a click opens it", async () => {
  await show([row("1", { name: "Ana", unread: 2, muted: true, pinned: true, last: last({ text: "see you" }) }), row("2", { name: "Budi", last: last({ at: 1, mine: true, state: "read" }) })], { current: "2" });
  expect(label("1")).toStartWith("Ana · 2 unread · see you · ");
  expect(label("1")).toEndWith(" · Pinned · Muted");
  expect(label("2")).toStartWith("Budi · You: hello · ");
  expect(html()).toMatch(/data-tick="read"/);
  expect(html()).toMatch(/bg-muted-foreground[^>]*data-unread=""[^>]*>2</); // muted: grey
  expect(/<BUTTON[^>]*data-chat-row="2"/.exec(html())![0]).toContain('aria-current="true"');
  expect(html()).toContain("min-h-14"); // higher than the 44 px a finger needs
  expect(html()).toContain('data-drive="private"');
  click(label("2"));
  expect(opened).toEqual(["2"]);
});

test("marked by hand: a dot and its words; more than 99 is short; a number beats the mark", async () => {
  await show([row("1", { marked: true }), row("2", { unread: 140, marked: true })]);
  expect(label("1")).toBe("Chat 1 · Marked as unread");
  expect(label("2")).toBe("Chat 2 · 140 unread");
  expect(html().match(/data-marked/g)).toHaveLength(1);
  expect(html()).toContain(">99+<");
});

test("a group with topics is a link to the real Telegram in a new tab", async () => {
  await show([row("-100", { kind: "group", topics: true })]);
  const link = /<A[^>]*>/.exec(html())![0];
  expect(link).toContain('href="https://web.telegram.org/a/#-100"');
  expect(link).toContain('target="_blank"');
  expect(label("-100")).toBe("Chat -100 · Opens in Telegram");
  expect(html()).not.toMatch(/<BUTTON[^>]*data-chat-row/);
});

test("media without words shows its sign and its word", async () => {
  await show([row("1", { last: last({ text: "", media: "location" }) })]);
  expect(html()).toContain("lucide-map-pin");
  expect(label("1")).toContain(" · Location · ");
});

test("a very long, a right-to-left and an emoji name are cut inside their own part", async () => {
  const names = ["x".repeat(200), "שלום עולם", "🎉".repeat(120)];
  await show(names.map((name, i) => row(String(i), { name, unread: 7, last: last({ at: AT - i }) })));
  for (const name of names) expect(html()).toMatch(new RegExp(`class="[^"]*min-w-0 flex-1 truncate[^"]*" dir="auto"[^>]*>${name}<`));
  expect(html().match(/<TIME class="shrink-0/g)).toHaveLength(3);
  expect(html().match(/shrink-0[^>]*data-unread/g)).toHaveLength(3);
});

test("five a page; the page stays when a frame comes, and falls back to the last one there is", async () => {
  await show(many(23));
  expect(ids()).toEqual(["1", "2", "3", "4", "5"]);
  expect(box.textContent).toContain("1–5 of 23");
  click("3");
  expect(ids()).toEqual(["11", "12", "13", "14", "15"]);
  await frame(ready(many(24)));
  expect(box.textContent).toContain("11–15 of 24");
  await frame(ready(many(7)));
  expect(ids()).toEqual(["6", "7"]);
});

test("nothing there: its words; the connection away: the time over the list", async () => {
  await show([], { since: AT });
  expect(box.textContent).toContain("No conversations yetChats from your Telegram appear here.");
  expect(box.textContent).toContain("as of 14:05, connecting…");
  await frame(ready(many(1)));
  expect(box.textContent).not.toContain("as of");
  await frame(new FilesError("GET", "/api/chats", 0, "The dashboard did not answer", "network"));
  expect(box.textContent).toMatch(/as of \d\d:\d\d, connecting…/);
  expect(ids()).toEqual(["1"]);
});

test("a conversation with a message that failed says so in its row, in place of the tick, until it is discarded", async () => {
  await show([row("1", { last: last({ mine: true, state: "read" }) }), row("2")]);
  const fail = async (code: string) => {
    refused = new FilesError("POST", "/", 502, "No", code);
    store.open("1");
    store.send("1", "x");
    await settle();
    if (code === "unsure") { // tried again by itself until its time is over
      setSystemTime(new Date(Date.now() + RESEND_FOR_MS + 1));
      for (const fn of waits.splice(0)) fn();
      await settle();
    }
    const { key } = store.snapshot().thread!.messages.at(-1)!.local!;
    store.back();
    flushSync(() => {});
    return key;
  };
  const says = (lang: "en" | "id", size: number) => { setCurrentLang(lang); flushSync(() => root!.render(<List size={size} current={null} />)); return label("1"); };
  const key = await fail("failed");
  expect(says("en", 5)).toStartWith("Chat 1 · You: hello · Not sent · ");
  expect(html()).toMatch(/aria-label="Not sent" class="[^"]*text-tone-danger-fg/);
  expect(html()).not.toContain("data-tick");
  expect(label("2")).toBe("Chat 2");
  expect(says("id", 4)).toContain(" · Tidak terkirim · ");
  store.discard("1", key);
  flushSync(() => {});
  expect(says("en", 5)).not.toContain("Not sent");
  expect(html()).toContain("data-tick");
  await fail("unsure");
  expect(says("en", 4)).toContain(" · Not sure it was sent · ");
  expect(says("id", 5)).toContain(" · Belum pasti terkirim · ");
});

test("Disconnect asks once; Cancel changes nothing; pressed twice it calls once", async () => {
  await show(many(1));
  const dialog = () => (function find(n: Node): (Node & { open?: boolean }) | null { return n.nodeName === "DIALOG" ? n : [...n.childNodes].map(find).find(Boolean) ?? null; })(box)!;
  const ask = async () => { click("Disconnect Telegram"); await settle(); };
  await ask();
  expect(dialog().open).toBe(true);
  expect(box.textContent).toContain("Only this computer is signed out.");
  click("Cancel");
  await settle();
  expect([dialog().open, unlinks]).toEqual([false, 0]);
  unlink = async () => { throw new FilesError("DELETE", "/", 503, "Telegram did not answer", "offline"); };
  await ask();
  click("Disconnect");
  await settle();
  expect(/role="alert"[^>]*>([^<]*)</.exec(html())![1]).toBe("Couldn't disconnect Telegram. Telegram did not answer. Try again.");
  unlink = async () => { await Bun.sleep(5); return { step: "unlinked", app: true, ended: false }; };
  await ask();
  unlinks = 0;
  const go = () => press(box, "Disconnect");
  go(); go();
  await Bun.sleep(20);
  flushSync(() => {});
  expect(unlinks).toBe(1);
  expect(box.textContent).toBe("gone");
});
