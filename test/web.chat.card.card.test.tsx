// The Messages card with his own Telegram conversations: its count and words, one of them open in the column, the drawer and the large layer.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { ChatRow, ChatsState } from "../src/chats/chats.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import type { MessagesAnswer, MessagesApp } from "../src/messages/messages.apps.ts";
import { countText, type CardView } from "../src/web/components/workspace.dock.cards.tsx";
import { TelegramPanel, useTelegramCard } from "../src/web/components/workspace.dock.telegram.tsx";
import { hold, peek, heldKey, resetStore } from "../src/web/lib/api.store.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { chatsStore } from "../src/web/lib/chats.use.ts";
import { installTinyDom, markupOf, press, stubDialog, tinyBox } from "./tiny.dom.helpers.ts";

// test-only fixtures
const AT = Date.now() - 60_000;
const LAYER = "ui:dock.expanded";
const app = (id: string, name: string, n: number): MessagesApp => ({ id, name, badge: n ? String(n) : "", count: n || null });
const wa = (n: number) => app("net.whatsapp.WhatsApp", "WhatsApp", n), slack = (n: number) => app("com.tinyspeck.slackmacgap", "Slack", n), tg = (n: number) => app("ru.keepcoder.Telegram", "Telegram", n);
const row = (id: string, o: Partial<ChatRow> = {}): ChatRow => ({ id, name: `Chat ${id}`, kind: "person", unread: 0, marked: false, muted: false, pinned: false, topics: false, canSend: true, avatar: null, web: `https://web.telegram.org/a/#${id}`, rev: 1, last: { seq: 1, at: AT - Number(id) * 60_000, mine: false, from: null, text: `line ${id}`, media: null, event: null, state: null }, ...o });
const many = (n: number, o: (i: number) => Partial<ChatRow> = () => ({})) => Array.from({ length: n }, (_, i) => row(String(i + 1), o(i + 1)));
const ready = (chats: ChatRow[], o: Partial<Extract<ChatsState, { step: "ready" }>> = {}): ChatsState => ({ step: "ready", me: { id: "9", name: "Me" }, chats, unread: chats.reduce((n, c) => n + (c.muted ? 0 : c.unread), 0), since: null, ...o });
const UNLINKED: ChatsState = { step: "unlinked", app: false, ended: false };
const BOT_OFF = { messages: [], more: false, queued: [], linked: false, bot: null };

const NAMES = ["localStorage", "sessionStorage", "fetch"] as const;
const real = NAMES.map((n) => [n, Object.getOwnPropertyDescriptor(globalThis, n)] as const);
let chats: ChatsState | "privacy" | "absent" | "watched" | "broken" | "offline" | "waits";
let apps: MessagesApp[];
let letGo = () => {};
let undo: (() => void)[] = [];
let root: Root | null = null;
let box: HTMLElement;
let card: CardView;
let draws = 0;
type El = HTMLElement & { attributes: Map<string, string> };
let focused: El | null = null;
const cancels = new Set<(e: Event) => void>();

beforeAll(() => {
  undo = [installTinyDom(), stubDialog()];
  const put = (o: object, n: string, d: PropertyDescriptor) => {
    const old = Object.getOwnPropertyDescriptor(o, n);
    Object.defineProperty(o, n, { configurable: true, ...d });
    undo.push(() => { if (old) Object.defineProperty(o, n, old); else delete (o as Record<string, unknown>)[n]; });
  };
  const proto = Object.getPrototypeOf(tinyBox()) as object;
  put(proto, "focus", { value(this: El) { focused = this; }, writable: true });
  put(proto, "closest", { value(this: El, tag: string) { for (let x: Node | null = this; x; x = x.parentNode) if (x.nodeName === tag.toUpperCase()) return x; return null; }, writable: true });
  put(proto, "children", { get(this: El) { return [...this.childNodes].filter((n) => n.nodeType === 1); } });
  put(proto, "addEventListener", { value(this: El, type: string, fn: (e: Event) => void, early?: unknown) { if (this.nodeName === "DIALOG" && type === "cancel" && early === true) cancels.add(fn); }, writable: true }); // React's own on a dialog is not an early one
  put(proto, "removeEventListener", { value(_: string, fn: (e: Event) => void) { cancels.delete(fn); }, writable: true });
  put(document, "activeElement", { get: () => focused });
  put(document, "hasFocus", { value: () => true });
  const storage = { getItem: () => null, setItem() {}, removeItem() {} };
  const g = (n: string, value: unknown) => Object.defineProperty(globalThis, n, { configurable: true, writable: true, value });
  g("localStorage", storage);
  g("sessionStorage", storage);
  g("fetch", async (input: unknown) => {
    const url = String(input);
    if (url.startsWith("/api/session")) return Response.json({ token: "test-only", write: true });
    if (url === "/api/messages") return Response.json({ state: "ok", at: Date.now(), here: true, mac: "mini", apps } satisfies MessagesAnswer);
    if (!url.startsWith("/api/chats")) return Response.json(BOT_OFF);
    if (chats === "offline") throw new TypeError("Failed to fetch");
    if (chats === "waits") return new Promise<Response>(() => {});
    if (chats === "broken") return Response.json({ error: "broken" }, { status: 500 });
    if (chats === "watched") return Response.json({ error: "No", code: "agent" }, { status: 409 });
    if (url === "/api/chats/link") return Response.json(chats = UNLINKED);
    if (chats === "privacy" || chats === "absent") return Response.json({ error: "No", code: chats === "absent" ? "agent" : chats }, { status: 403 });
    if (url === "/api/chats") return Response.json(chats);
    const chat = chats.step === "ready" && chats.chats.find((c) => url.startsWith(`/api/chats/${c.id}?`));
    if (url.endsWith("/send")) return new Promise<Response>((done) => { letGo = () => done(Response.json({ error: "Not sent" }, { status: 500 })); });
    return chat ? Response.json({ chat, messages: [], more: false, firstUnread: null }) : Response.json({ unread: 0 });
  });
});
beforeEach(() => { apps = []; chats = "absent"; letGo = () => {}; draws = 0; focused = null; resetSession(); });
afterEach(async () => {
  close();
  letGo(); // the store reads nothing while a message is on its way
  chats = "absent";
  await chatsStore.changed();
  Object.assign(chatsStore, { view: { state: null, trouble: null, okAt: null, thread: null, faces: new Map() } }); // as on a new page
  resetStore();
  setCurrentLang("en");
});
afterAll(async () => {
  await Bun.sleep(20);
  for (const fn of undo.reverse()) fn();
  for (const [n, d] of real) if (d) Object.defineProperty(globalThis, n, d); else delete (globalThis as Record<string, unknown>)[n];
});

function Card() { draws++; card = useTelegramCard(true); return <>{card.body}</>; }
const Drawer = () => <dialog><div data-under=""><Card /></div></dialog>;
const settle = async () => { await Bun.sleep(10); flushSync(() => {}); };
async function open(state: typeof chats, what = <Card />) {
  chats = state;
  box = tinyBox();
  root = createRoot(box);
  flushSync(() => root!.render(what));
  await settle();
}
function close() { flushSync(() => root?.unmount()); root = null; }
async function frame(state: typeof chats) { chats = state; await chatsStore.changed(); await settle(); }
const html = () => markupOf(box);
const said = () => box.textContent!;
const ids = () => [...html().matchAll(/data-chat-row="([^"]+)"/g)].map((m) => m[1]);
const all = (n: Node): El[] => [...n.childNodes].flatMap((c) => (c.nodeType === 1 ? [c as El, ...all(c)] : []));
const byAttr = (name: string, value?: string) => all(box).find((el) => el.hasAttribute(name) && (value === undefined || el.getAttribute(name) === value));
const propsOf = (el: El) => Object.entries(el).find(([k]) => k.startsWith("__reactProps$"))![1] as { onKeyDown: (e: object) => void };
const click = async (label: string) => { flushSync(() => press(box, label)); await settle(); };
const openRow = (id: string) => click(byAttr("data-chat-row", id)!.getAttribute("aria-label")!);
const conversations = () => all(box).filter((el) => el.nodeName === "SECTION" && el.getAttribute("aria-label")?.startsWith("Chat with")).length;
const listHidden = () => { for (let x: Node | null = byAttr("data-chat-row") ?? null; x && x !== box; x = x.parentNode) if ((x as El).getAttribute("class")?.split(" ")[0] === "hidden") return true; return false; };
const count = () => card.count && countText(card.count);

describe("the closed card and its rows", () => {
  test("23 conversations, four unread, one of them muted", async () => {
    apps = [wa(3), slack(1)];
    await open(ready(many(23, (i) => ({ unread: { 2: 5, 4: 2, 6: 9, 8: 1 }[i] ?? 0, muted: i === 6, name: i === 4 ? "Kerja" : `Chat ${i}` }))));
    expect([count(), card.meta, card.warn, card.count?.warn]).toEqual(["12", "Chat 2 5 · Kerja 2 · Chat 8 1 · +2", true, true]);
    expect(card.facts.still).toBe(false);
    expect(ids()).toHaveLength(5);
    expect(said()).toContain("1–5 of 23");
  });

  test("the Telegram apps are gone, with their numbers; the others stay under the list", async () => {
    apps = [tg(12), wa(0)];
    await open(ready([row("1", { name: "Ana", unread: 3 })]));
    expect([count(), card.meta]).toEqual(["3", "Ana 3"]);
    expect(html()).not.toMatch(/truncate text-sm">Telegram</);
    expect(said().indexOf("Ana")).toBeLessThan(said().indexOf("WhatsApp"));
    expect(said().indexOf("WhatsApp")).toBeLessThan(said().indexOf("Set up"));
  });

  test("only Telegram runs here: no word that no app runs; no conversation: its own words", async () => {
    apps = [tg(1)];
    await open(ready([]));
    expect(said()).toContain("No conversations yetChats from your Telegram appear here.");
    expect(said()).not.toContain("No chat app is running");
    expect([count(), card.meta, card.facts.still]).toEqual([undefined, "No unread messages", true]);
    setCurrentLang("id");
    await frame(ready([], { since: AT }));
    expect(said()).toContain("Belum ada percakapan");
    expect(card.meta).toBe("Tidak ada pesan belum dibaca");
  });

  test("a very long name is cut on the closed card, so its number and the next name stay", async () => {
    apps = [wa(2)];
    await open(ready([row("1", { name: "x".repeat(200), unread: 4 })]));
    expect(card.meta).toBe(`${"x".repeat(27)}… 4 · WhatsApp 2`);
  });

  test("without a linked Telegram the card is as it was", async () => {
    apps = [tg(12), wa(3)];
    await open("absent");
    const before = html();
    const facts = [count(), card.meta, card.warn];
    expect(facts).toEqual(["15", "Telegram 12 · WhatsApp 3", true]);
    await frame("broken");
    expect(html()).toBe(before);
    await frame(UNLINKED);
    expect([count(), card.meta, card.warn]).toEqual(facts as never);
    const text = said();
    await frame("absent");
    expect(text).toEndWith(said()); // the same, under the row that links it
    expect(text.length).toBeGreaterThan(said().length);
  });

  test("linked but no list: the heading with Disconnect over one quiet line, the apps under it as before", async () => {
    apps = [tg(12)];
    await open({ step: "connecting" });
    for (const [state, line] of [
      [{ step: "connecting" }, "Connecting to Telegram…"], [{ step: "trouble", why: "offline", until: null, linked: true }, "Telegram can't be reached right now."],
      [{ step: "trouble", why: "wait", until: null, linked: true }, "Telegram asks to wait a moment."], [{ step: "trouble", why: "vault", until: null, linked: true }, "Your Telegram chats can't be shown right now."],
    ] as const) {
      await frame(state);
      expect(said()).toStartWith("Your Telegram chats");
      expect(said()).toContain("Disconnect Telegram");
      expect(said()).toContain(line);
      expect(said()).toContain("Telegram12 unread");
      expect(count()).toBe("12");
    }
  });

  test("privacy mode hides them; a server that is gone leaves the list with its time", async () => {
    await open(ready(many(2)));
    await frame("offline");
    expect(said()).toMatch(/as of \d\d:\d\d, connecting…/);
    expect(ids()).toEqual(["1", "2"]);
    await frame("privacy");
    expect(ids()).toEqual([]);
    expect(said()).toContain("privacy mode");
    expect(said()).not.toContain("Chat 1");
  });

  test("Disconnect works without a list; refused numbers: the same heading over the form", async () => {
    await open({ step: "trouble", why: "offline", until: null, linked: true });
    await click("Disconnect Telegram");
    await click("Disconnect");
    expect(said()).toContain("Read and answer Telegram here");
    expect(said()).not.toContain("Disconnect Telegram");
    await frame({ step: "trouble", why: "app", until: null, linked: true });
    expect(said()).toStartWith("Your Telegram chats");
    expect(said()).toContain("Disconnect Telegram");
    expect(all(box).filter((el) => el.nodeName === "TEXTAREA")).toHaveLength(1);
    await frame({ step: "trouble", why: "app", until: null, linked: false });
    expect(said()).not.toContain("Disconnect Telegram");
  });

  for (const [where, what] of [["card", () => <Card />], ["large layer", () => <TelegramPanel />]] as const) test(`an agent's browser is open, in the ${where}: one sentence with a link, no name left in the page, and all of it back`, async () => {
    const ana = () => ready(many(3, (i) => ({ name: `Ana ${i}`, unread: 1 })));
    await open(ana(), what());
    expect([html().includes("Ana"), /\bline \d/.test(html())]).toEqual([true, true]);
    await frame("watched");
    expect(said()).toContain("An agent's browser is open, so your chats are hidden. They come back by themselves when it closes or you take it over. Show browsers");
    expect(html()).toMatch(/<A[^>]*href="#\/browser"[^>]*>Show browsers</);
    expect([html().includes("Ana"), /\bline \d/.test(html())]).toEqual([false, false]);
    if (where === "card") expect([card.meta?.includes("Ana"), card.facts.still, card.facts.content]).toEqual([false, false, true]); // the card stays open around the sentence
    await frame(ana());
    expect(ids()).toEqual(["1", "2", "3"]);
    expect(said()).not.toContain("Show browsers");
    await openRow("2");
    await frame("watched");
    expect([html().includes("Ana"), conversations()]).toEqual([false, 0]);
    await frame(ana());
    expect(conversations()).toBe(1);
    setCurrentLang("id");
    await frame("watched");
    expect(said()).toContain("Browser agent sedang terbuka, jadi chat Anda disembunyikan. Chat muncul lagi sendiri setelah browser itu ditutup atau Anda ambil alih. Lihat browser");
  });

  test("the card waits for the first answer about them, and a failed one lets it go on", async () => {
    await open("waits");
    expect(card.facts.loading).toBe(true);
    close();
    Object.assign(chatsStore, { running: null });
    await open("broken");
    expect(card.facts.loading).toBe(false);
  });
});

describe("one conversation open", () => {
  test("in the column it takes the card; a frame leaves it open; back is the same page, on its row", async () => {
    apps = [wa(1)];
    await open(ready(many(23)));
    await click("2");
    await openRow("7");
    expect([conversations(), listHidden(), card.facts.still]).toEqual([1, true, false]);
    expect(html()).toContain("h-[min(26rem,70dvh)]");
    await frame(ready(many(23, (i) => (i === 7 ? { rev: 2, unread: 1 } : {}))));
    expect(conversations()).toBe(1);
    await click("Back to the chats");
    expect([conversations(), listHidden(), ids()]).toEqual([0, false, ["6", "7", "8", "9", "10"]]);
    expect(focused!.getAttribute("data-chat-row")).toBe("7");
  });

  test("a message on its way draws the conversation, not the whole column", async () => {
    await open(ready(many(2)));
    await openRow("1");
    const before = draws;
    chatsStore.send("1", "on my way");
    await settle();
    expect(said()).toContain("on my way");
    expect(draws).toBe(before);
  });

  test("a conversation that comes back by itself leaves the focus in the box he types in", async () => {
    await open(ready(many(2)));
    await openRow("1");
    expect(focused!.nodeName).toBe("TEXTAREA");
    await frame("watched");
    const elsewhere = document.createElement("textarea") as unknown as El;
    focused = elsewhere;
    await frame(ready(many(2)));
    expect([conversations(), focused === elsewhere]).toEqual([1, true]);
  });

  test("Disconnect beside an open conversation takes the text in its typing box out of this browser", async () => {
    const kept = new Map([["cm.draft.chat:1", "{}"]]);
    const old = globalThis.localStorage;
    globalThis.localStorage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); }, key: (i: number) => [...kept.keys()][i] ?? null, get length() { return kept.size; } } as Storage;
    try {
      await open(ready(many(2)), <TelegramPanel />);
      await openRow("1");
      const typing = propsOf(all(box).find((el) => el.nodeName === "TEXTAREA")!) as unknown as { onChange: (e: object) => void };
      flushSync(() => typing.onChange({ target: { value: "not sent yet" } }));
      expect([...kept.keys()]).toContain("cm.draft.tg:1");
      await click("Disconnect Telegram");
      await click("Disconnect");
      await Bun.sleep(1_000);
      expect([...kept.keys()]).toEqual(["cm.draft.chat:1"]);
    } finally { globalThis.localStorage = old; }
  });

  test("he signs out on his phone: the row that links it, nothing left of the conversation", async () => {
    await open(ready(many(2, () => ({ name: "Ana" }))));
    await openRow("1");
    await frame({ step: "unlinked", app: true, ended: true });
    expect([conversations(), ids()]).toEqual([0, []]);
    expect(said()).not.toContain("Ana");
  });

  test("in the drawer it covers everything; the first Escape leaves it, the next one is the drawer's", async () => {
    await open(ready(many(3)), <Drawer />);
    const under = byAttr("data-under") as El & { inert?: boolean };
    const dialog = byAttr("data-under")!.parentNode as El;
    expect(cancels.size).toBe(0);
    await openRow("2");
    expect([conversations(), under.inert, listHidden(), byAttr("data-chats-cover")!.parentNode === dialog]).toEqual([1, true, false, true]);
    expect(html()).not.toContain('aria-label="Show larger"');
    // An Escape no key handler heard: the browser asks the drawer to close.
    let stopped = 0;
    const cancel = { target: dialog, preventDefault: () => { stopped++; }, stopImmediatePropagation: () => { stopped++; } } as unknown as Event;
    const ask = () => flushSync(() => { for (const fn of [...cancels]) fn(cancel); });
    ask();
    await settle();
    expect([stopped, conversations(), under.inert]).toEqual([2, 0, false]);
    expect(focused!.getAttribute("data-chat-row")).toBe("2");
    ask();
    expect(stopped).toBe(2); // nothing keeps the drawer from closing now
  });

  test("Escape on the conversation's own frame goes back too", async () => {
    await open(ready(many(3)));
    focused = byAttr("data-chat-row", "1")!;
    await openRow("1");
    const frameOf = all(box).find((el) => el.getAttribute("tabindex") === "-1" && el.getAttribute("class")?.includes("26rem"))!;
    let used = false;
    flushSync(() => propsOf(frameOf).onKeyDown({ key: "Escape", target: frameOf, currentTarget: frameOf, defaultPrevented: false, preventDefault: () => { used = true; } }));
    expect([used, conversations()]).toEqual([true, 0]);
  });

  test("the large layer has it alone, and the card shows it once that is closed", async () => {
    const Both = () => <><Card />{peek(heldKey(LAYER))?.data === "telegram" && <TelegramPanel />}</>;
    await open(ready(many(3)), <Both />);
    await openRow("1");
    await click("Show larger");
    expect(peek(heldKey(LAYER))?.data).toBe("telegram");
    flushSync(() => root!.render(<Both key="large" />));
    await settle();
    expect(conversations()).toBe(1);
    expect(html()).not.toContain("h-[min(26rem,70dvh)]");
    flushSync(() => { hold(LAYER, null); root!.render(<Both key="closed" />); });
    await settle();
    expect(conversations()).toBe(1);
    expect(html()).toContain("h-[min(26rem,70dvh)]");
  });
});

describe("the large layer", () => {
  test("his chats first, beside 'Pick a chat'; the other tab has the apps and the bot; arrow keys turn", async () => {
    apps = [tg(4), wa(2)];
    await open(ready(many(23)), <TelegramPanel />);
    expect(ids()).toHaveLength(20);
    expect(said()).toContain("Pick a chatIts messages appear here.");
    expect(said()).not.toContain("WhatsApp");
    await openRow("3");
    expect([conversations(), byAttr("data-chat-row", "3")!.getAttribute("aria-current")]).toEqual([1, "true"]);
    flushSync(() => propsOf(byAttr("role", "tablist")!).onKeyDown({ key: "ArrowRight", preventDefault() {} }));
    await settle();
    expect(focused!.textContent).toBe("Agents' bot");
    expect(conversations()).toBe(0);
    expect(said()).toContain("WhatsApp2 unread");
    expect(html()).not.toMatch(/truncate text-sm">Telegram</);
    await click("My chats");
    expect(conversations()).toBe(1);
  });

  test("not linked: no tabs, the row that links it over what stood there before", async () => {
    apps = [wa(2)];
    await open("absent", <TelegramPanel />);
    const before = said();
    await frame(UNLINKED);
    expect(html()).not.toContain('role="tablist"');
    expect(said()).toEndWith(before);
    expect(said().length).toBeGreaterThan(before.length);
  });
});
