// One of the owner's Telegram conversations in the Messages card: what is drawn, and what his keys and clicks do.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createElement as h, useSyncExternalStore, type ComponentType } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { CHAT_PAGE, CHAT_TEXT_MAX, type ChatMessage, type ChatRow, type ChatSendBody, type ChatsState } from "../src/chats/chats.types.ts";
import type { FileView } from "../src/people/people.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { chatActions, chatDraftKeyOf, ChatsThread, type ChatsThreadProps } from "../src/web/components/chats.thread.tsx";
import { PeopleBubble } from "../src/web/components/people.bubble.tsx";
import { PeopleComposer } from "../src/web/components/people.composer.tsx";
import { DRAFT_MAX_CHARS } from "../src/web/lib/chat.draft.ts";
import type { ChatsApi } from "../src/web/lib/chats.client.ts";
import { ChatsStore, type ChatsView, type ChatThread, type ShownChatMessage } from "../src/web/lib/chats.store.ts";
import { FilesError } from "../src/web/lib/workspace.files.ts";
import { installTinyDom, markupOf, press, stubDialog, tinyBox } from "./tiny.dom.helpers.ts";

const NOW = Date.now();
const row = (id: string, o: Partial<ChatRow> = {}): ChatRow => ({ id, name: `Chat ${id}`, kind: "person", unread: 0, marked: false, muted: false, pinned: false, topics: false, canSend: true, avatar: null, web: `https://web.telegram.org/a/#${id}`, rev: 1, last: null, ...o });
const msg = (seq: number, o: Partial<ChatMessage> = {}): ChatMessage => ({ id: String(seq), mine: false, seq, at: NOW, kind: "msg", text: `text ${seq}`, quote: null, file: null, state: null, from: null, quoteFrom: null, quoteMedia: null, forwarded: null, edited: false, media: null, event: null, ...o });
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => msg(a + i));
const photo = (id: string): FileView => ({ id, name: "photo.jpg", size: 9, state: "done", moved: 9, picture: true, program: false, thumb: null, pause: null });
const ANA = { id: "11", name: "Ana" }, BUDI = { id: "12", name: "Budi" };
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);

const threadOf = (messages: ShownChatMessage[], o: Partial<ChatThread> = {}): ChatThread => ({ chat: "1", row: row("1"), messages, firstUnread: null, loaded: true, more: false, older: false, noWrite: false, trouble: null, ...o });
const viewOf = (thread: ChatThread | null, o: Partial<ChatsView> = {}): ChatsView => ({ state: { step: "ready", me: { id: "9", name: "Me" }, chats: thread?.row ? [thread.row] : [], unread: 0, since: null }, trouble: null, okAt: null, thread, faces: new Map(), ...o });
const idle = new ChatsStore({} as ChatsApi, (() => () => {}) as never);
const html = (messages: ShownChatMessage[], o: Partial<ChatThread> = {}, props: Partial<ChatsThreadProps> = {}) => renderToStaticMarkup(h(ChatsThread, { view: viewOf(threadOf(messages, o)), store: idle, ...props }));
const count = (text: string, part: string | RegExp) => text.split(part).length - 1;

function server(messages: Record<string, ChatMessage[]>, rows = Object.keys(messages).map((id) => row(id))) {
  const s = { messages, rows, calls: [] as string[], bodies: [] as ChatSendBody[], firstUnread: null as number | null, sendFail: null as unknown, hold: null as Promise<void> | null };
  const bump = (chat: string) => { s.rows = s.rows.map((r) => (r.id === chat ? { ...r, rev: r.rev + 1 } : r)); };
  const api = {
    async state(): Promise<ChatsState> { return { step: "ready", me: { id: "9", name: "Me" }, chats: s.rows.map((r) => ({ ...r })), unread: 0, since: null }; },
    async page(chat: string, before = Infinity) {
      s.calls.push(`page ${chat}${before === Infinity ? "" : ` before ${before}`}`);
      const all = s.messages[chat]!.filter((m) => m.seq < before);
      return { chat: { ...s.rows.find((r) => r.id === chat)! }, messages: structuredClone(all.slice(-CHAT_PAGE)), more: all.length > CHAT_PAGE, firstUnread: before === Infinity ? s.firstUnread : null };
    },
    async send(chat: string, body: ChatSendBody) {
      s.bodies.push(body);
      await s.hold;
      if (s.sendFail) throw s.sendFail;
      const message = msg((s.messages[chat]!.at(-1)?.seq ?? 0) + 1, { mine: true, text: body.text, state: "sent" });
      s.messages[chat]!.push(message);
      bump(chat);
      return { message };
    },
    async read(chat: string, upTo: number) { s.calls.push(`read ${chat} ${upTo}`); return { unread: 0 }; },
    async photo() { return new Blob([PNG]); },
  } as unknown as ChatsApi;
  return Object.assign(s, { api, bump });
}

// ------------------------------------------------------------ a page small enough to know: 100 px a message, a box of 400 px

type El = HTMLElement & { attributes: Map<string, string> };
interface Key { key: string; target: El; currentTarget: El; nativeEvent: Key; defaultPrevented: boolean; preventDefault(): void; stopPropagation(): void; shiftKey: boolean; altKey: boolean }
type Handlers = Record<"onKeyDown" | "onChange" | "onScroll" | "onPaste" | "onClick" | "onFocus", (e: unknown) => void>;
const ROW_PX = 100, BOX_PX = 400;
const matches = (el: El, selector: string) => selector.split(",").some((one) => {
  const attr = /^\[([\w-]+)(?:="?([^"\]]*)"?)?\]$/.exec(one);
  if (!attr) return el.nodeName === one.toUpperCase();
  const value = el.getAttribute?.(attr[1]!) ?? null;
  return value !== null && (attr[2] === undefined || value === attr[2]);
});
const under = (el: El): El[] => [...el.childNodes as unknown as El[]].flatMap((c) => [c, ...under(c)]);
const kids = (el: El, selector: string) => under(el).filter((x) => x.nodeType === 1 && matches(x, selector));
const propsOf = (el: El) => Object.entries(el).find(([k]) => k.startsWith("__reactProps$"))![1] as Handlers & Record<string, unknown>;

let restore = () => {};
let undo: (() => void)[] = [];
let root: Root | null = null;
let front = true;
let focused: El | null = null;
let shownRow: string | null = null;
const listeners = new Map<string, Set<() => void>>();
const drafts = new Map<string, string>();
beforeAll(() => {
  restore = installTinyDom();
  undo.push(stubDialog());
  const proto = Object.getPrototypeOf(tinyBox()) as Record<string, unknown>;
  const put = (o: object, name: string, d: PropertyDescriptor) => {
    const old = Object.getOwnPropertyDescriptor(o, name);
    Object.defineProperty(o, name, { configurable: true, ...d });
    undo.push(() => { if (old) Object.defineProperty(o, name, old); else delete (o as Record<string, unknown>)[name]; });
  };
  const fn = (o: object, name: string, value: unknown) => put(o, name, { value, writable: true });
  put(proto, "dataset", { get(this: El) { return Object.fromEntries([...this.attributes].filter(([k]) => k.startsWith("data-")).map(([k, v]) => [k.slice(5).replace(/-(\w)/g, (_, c: string) => c.toUpperCase()), v])); } });
  fn(proto, "querySelectorAll", function (this: El, s: string) { return kids(this, s); });
  fn(proto, "querySelector", function (this: El, s: string) { return kids(this, s)[0] ?? null; });
  fn(proto, "closest", function (this: El, s: string) { for (let x: El | null = this; x; x = x.parentNode as El | null) if (matches(x, s)) return x; return null; });
  fn(proto, "focus", function (this: El) { focused = this; });
  fn(proto, "scrollTo", function (this: El, o: { top: number }) { this.scrollTop = Math.max(0, o.top - BOX_PX); });
  fn(proto, "scrollIntoView", function (this: El) { shownRow = this.getAttribute("data-people-msg"); });
  fn(proto, "getBoundingClientRect", function (this: El) {
    const log = this.closest<El>("[role=log]");
    const at = this.getAttribute("role") === "log" || !log ? 0 : kids(log, "[data-seq]").indexOf(this) * ROW_PX - log.scrollTop;
    const height = this.getAttribute("role") === "log" ? BOX_PX : ROW_PX;
    return { left: 0, right: 300, width: 300, top: at, bottom: at + height, height };
  });
  const create = document.createElement.bind(document);
  fn(document, "createElement", (name: string) => {
    const el = create(name) as El;
    Object.defineProperty(el, "scrollHeight", { get: () => (el.getAttribute("role") === "log" ? kids(el, "[data-seq]").length * ROW_PX : 0) });
    Object.defineProperty(el, "clientHeight", { get: () => (el.getAttribute("role") === "log" ? BOX_PX : 0) });
    return el;
  });
  fn(document, "hasFocus", () => front);
  fn(globalThis, "innerWidth", 1200);
  fn(globalThis, "innerHeight", 800);
  fn(globalThis, "addEventListener", (name: string, f: () => void) => listeners.set(name, (listeners.get(name) ?? new Set()).add(f)));
  fn(globalThis, "removeEventListener", (name: string, f: () => void) => listeners.get(name)?.delete(f));
  fn(globalThis, "localStorage", { getItem: (k: string) => drafts.get(k) ?? null, setItem: (k: string, v: string) => void drafts.set(k, v), removeItem: (k: string) => void drafts.delete(k) });
});
beforeEach(() => { front = true; focused = null; shownRow = null; drafts.clear(); });
afterEach(() => {
  if (root) flushSync(() => root!.unmount());
  root = null;
  setCurrentLang("en");
});
afterAll(async () => {
  await Bun.sleep(20); // React's scheduler still reads `window` after the last unmount
  for (const f of undo.reverse()) f();
  undo = [];
  restore();
});

const settle = async () => { for (let i = 0; i < 4; i++) await Bun.sleep(1); flushSync(() => {}); };

async function page(s: ReturnType<typeof server>, chat: string, props: Partial<ChatsThreadProps> = {}) {
  const store = new ChatsStore(s.api, (() => () => {}) as never);
  const back = { times: 0 };
  const onBack = () => { back.times++; };
  const Page = () => h(ChatsThread, { view: useSyncExternalStore(store.subscribe, store.snapshot), store, onBack, ...props });
  const box = tinyBox() as El;
  await store.changed();
  store.open(chat);
  root = createRoot(box);
  flushSync(() => root!.render(h(Page)));
  await settle();
  const one = (selector: string) => kids(box, selector)[0]!;
  /** The key goes up from where it was pressed, as in a browser. */
  const key = (target: El, name: string) => {
    let stopped = false;
    const e = { key: name, target, defaultPrevented: false, shiftKey: false, altKey: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { stopped = true; } } as Key;
    e.nativeEvent = e;
    for (let x: El | null = target; x && x !== box && !stopped; x = x.parentNode as El | null) { e.currentTarget = x; const { onKeyDown } = propsOf(x); flushSync(() => onKeyDown?.(e)); }
    return e.defaultPrevented;
  };
  const type = (value: string) => flushSync(() => propsOf(one("textarea")).onChange({ target: { value } }));
  const texts = () => kids(box, "[data-bubble]").map((b) => b.textContent);
  const menu = (m: string) => { flushSync(() => propsOf(kids(box, "[data-people-msg]").find((r) => r.getAttribute("data-people-msg") === m)!.querySelector<El>("[aria-label=Message options]")!).onClick({ currentTarget: one("[data-bubble]") })); return kids(box, "[role=menuitem]").map((i) => i.textContent); };
  return { store, box, back, one, key, type, texts, menu, press: (t: string) => flushSync(() => press(box, t)), text: () => box.textContent!, all: (s: string) => kids(box, s) };
}

// ------------------------------------------------------------ what is drawn

describe("who wrote it", () => {
  const four = [msg(1, { from: ANA }), msg(2, { from: ANA }), msg(3, { from: BUDI }), msg(4, { mine: true, state: "read" })];
  test("a group: the name once above a run, in one colour per person, none above his own", () => {
    const out = html(four, { row: row("1", { kind: "group" }) });
    expect([...out.matchAll(/data-from="" title="(\w+)"/g)].map((m) => m[1])).toEqual(["Ana", "Budi"]);
    const color = (name: string, page = out) => new RegExp(`title="${name}" class="[^"]*(text-role-\\d+-fg)`).exec(page)![1];
    expect(color("Ana")).not.toBe(color("Budi")!);
    expect(color("Anna", html([msg(1, { from: { ...ANA, name: "Anna" } })], { row: row("1", { kind: "group" }) }))).toBe(color("Ana")!);
    expect(out).toContain('aria-label="Ana,');
  });
  test("one person: no names; a nameless writer in a group is Someone", () => {
    expect(html(four.map((m) => ({ ...m, from: null })))).not.toContain("data-from");
    expect(html([msg(1)], { row: row("1", { kind: "group" }) })).toContain('title="Someone"');
  });
  test("a quote names its own writer, a forward and an edit say so", () => {
    const quote = { id: "1", mine: false, text: "when?", fileName: null, gone: false };
    const out = html([msg(5, { from: BUDI, quote, quoteFrom: "Ana", forwarded: "News <b>", edited: true })], { row: row("1", { kind: "group" }) });
    expect(out).toContain('aria-label="Go to the message from Ana"');
    expect(out).toContain("Forwarded from News &lt;b&gt;");
    expect(out).toContain("<span>edited</span><time");
    const wordless = (o: Partial<ChatMessage>, fileName: string | null = null) => html([msg(5, { quote: { ...quote, text: "", fileName }, ...o })]);
    expect(wordless({})).toContain('<span class="truncate">Message</span>');
    expect(wordless({ quoteMedia: "photo" })).toContain('<span class="truncate">Photo</span>');
    expect(wordless({ quoteMedia: "file" }, "a.pdf")).toContain('<span class="truncate">File · a.pdf</span>');
  });
});

describe("what is not a text", () => {
  test("a voice message, a sticker and a nameless poll: word, facts and the way to Telegram", () => {
    const out = html([
      msg(1, { text: "", media: { kind: "voice", name: null, size: 2048, seconds: 187 } }),
      msg(2, { text: "", media: { kind: "sticker", name: "👍", size: null, seconds: null } }),
      msg(3, { text: "", media: { kind: "poll", name: null, size: null, seconds: null } }),
    ]);
    for (const part of ["Voice message", "3:07 · 2 KB", "Sticker 👍", ">Poll<"]) expect(out).toContain(part);
    expect(count(out, 'href="https://web.telegram.org/a/#1" target="_blank" rel="noopener noreferrer"')).toBe(4); // the header's too
    expect(count(out, /data-media="\w+"/)).toBe(3);
  });
  test("a photo is a picture, not a line; Telegram's own line is no bubble and has no menu", () => {
    const pic = html([msg(1, { text: "", file: photo("1/1"), media: { kind: "photo", name: null, size: 9, seconds: null } })]);
    expect(pic).toContain('aria-label="Show picture photo.jpg large"');
    expect(pic).toMatch(/data-seq="1"[^>]*aria-label="[^"]*: Photo"/);
    expect(pic).not.toContain("data-media");
    const line = html([msg(1, { text: "", event: { what: "joined", who: "Ana", text: null, seconds: null } })]);
    expect(line).toMatch(/data-chat-event=""[^>]*>.*Ana joined/);
    for (const gone of ["data-bubble", "Message options"]) expect(line).not.toContain(gone);
  });
  test("an address is a link and nothing is fetched for it", () => {
    const out = html([msg(1, { text: "see https://example.com/a" })]);
    expect(out).toContain('href="https://example.com/a"');
    expect(out).not.toContain("<img");
  });
});

test("very long names and texts may break or are cut; right-to-left finds its own direction", () => {
  const long = "x".repeat(200), text = "y".repeat(CHAT_TEXT_MAX);
  const out = html([msg(1, { from: { id: "3", name: long }, forwarded: long, text }), msg(2, { from: ANA, text: "שלום" }), msg(3, { from: ANA, text: "🎉" })], { row: row("1", { kind: "group", name: long }) });
  expect(out).toContain("Read more");
  expect(out).not.toContain(text);
  for (const [, cls] of out.matchAll(new RegExp(`title="[^"]*${long}" class="([^"]*)"`, "g"))) expect(cls).toContain("truncate");
  expect(out).toMatch(/<p dir="auto" class="[^"]*overflow-wrap:anywhere[^"]*">שלום/);
  expect(out).toMatch(/text-4xl[^>]*>🎉/);
});

describe("states", () => {
  test("loading, trouble with what is there, nothing written yet, nothing open", () => {
    const loading = html([msg(1)], { loaded: false });
    expect(loading).toContain("Loading…");
    expect(loading).not.toContain("text 1"); // it would jump to the first unread one a moment later
    const trouble = html([msg(1)], { trouble: { kind: "error", text: "Telegram said no" } });
    for (const part of ["Telegram said no", "text 1"]) expect(trouble).toContain(part);
    expect(html([])).toContain("No messages yet");
    expect(renderToStaticMarkup(h(ChatsThread, { view: viewOf(null), store: idle }))).toBe("");
  });
  test("where he may not write, words stand for the box, and there is no Reply", () => {
    for (const o of [{ row: row("1", { canSend: false }) }, { noWrite: true }]) {
      const out = html([msg(1, { text: "", media: { kind: "voice", name: null, size: null, seconds: 1 } })], o);
      expect(out).toContain("Only admins can write here");
      expect(out).not.toContain("<textarea");
      expect(out).not.toContain("Message options"); // no Reply and nothing to copy: no empty menu
    }
  });
  test("the head: name, a quiet line only with something to say, Telegram, larger", () => {
    const plain = html([]);
    expect(plain).toMatch(/^<section [^>]*data-drive="private"/);
    for (const gone of ["Back to the chats", "Show larger", "Muted"]) expect(plain).not.toContain(gone);
    const full = html([], { row: row("1", { muted: true }) }, { onBack() {}, onExpand() {}, backClass: "lg:hidden" });
    for (const part of ["Back to the chats", "lg:hidden", "Show larger", "Muted", 'aria-label="Open in Telegram"']) expect(full).toContain(part);
    const away = viewOf(threadOf([]));
    expect(renderToStaticMarkup(h(ChatsThread, { view: { ...away, state: { ...away.state as Extract<ChatsState, { step: "ready" }>, since: NOW } }, store: idle }))).toMatch(/as of \d\d:\d\d, connecting…/);
  });
  test("Indonesian", () => {
    setCurrentLang("id");
    const out = html([msg(1, { text: "", edited: true, media: { kind: "voice", name: null, size: null, seconds: 5 } })], { row: row("1", { canSend: false }) }, { onBack() {}, onExpand() {} });
    for (const part of ["Pesan suara", "diedit", "Buka di Telegram", "Kembali ke chat", "Tampilkan lebih besar", "Hanya admin yang bisa menulis di sini"]) expect(out).toContain(part);
  });
});

test("the menu: Reply, Copy; a failed one Try again, Copy, Discard; never delete", () => {
  const f = { canWrite: true, onReply() {}, onCopy() {}, onRetry() {}, onDiscard() {} };
  const labels = (m: ShownChatMessage, canWrite = true) => chatActions(m, { ...f, canWrite }).map((a) => a.label);
  const local = { key: "k", progress: null, error: "x", url: null };
  expect(labels(msg(1))).toEqual(["Reply", "Copy"]);
  expect(labels(msg(1), false)).toEqual(["Copy"]);
  expect(labels(msg(1, { text: "" }))).toEqual(["Reply"]);
  expect(labels({ ...msg(1, { mine: true, state: "failed" }), local })).toEqual(["Try again", "Copy", "Discard"]);
  expect(labels({ ...msg(1, { mine: true, state: "waiting" }), local })).toEqual(["Copy"]);
});

test("the shared bubble and box are as before without the new props", () => {
  const acts = { menu() {}, jump() {}, retry() {}, file: async () => new Blob([]) };
  const bubble = renderToStaticMarkup(h(PeopleBubble, { message: msg(1), name: "Nabila", tight: false, tail: true, flash: false, stop: false, acts }));
  for (const gone of ["data-from", "edited", "Forwarded", "data-media", "min-w-28", "w-20"]) expect(bubble.replace("min-w-20", "")).not.toContain(gone);
  expect(bubble).toContain('aria-label="Message options"');
  const box = renderToStaticMarkup(h(PeopleComposer, { device: "d", name: "Nabila", reply: null, onCancelReply() {}, onSend() {}, onFiles() {}, onPick() {}, noFiles: null }));
  expect(box).toContain('aria-label="Attach"');
  expect(html([])).not.toContain('aria-label="Attach"');
});

describe("a bubble says nothing untrue", () => {
  const acts = { menu() {}, jump() {}, retry() {}, file: async () => new Blob([]) };
  const bubble = (m: ShownChatMessage) => renderToStaticMarkup(h(PeopleBubble, { message: m, name: "Ana", tight: false, tail: true, flash: false, stop: false, menu: false, acts }));
  const buttons = (out: string) => [...out.matchAll(/<button[^>]*>(.*?)<\/button>/g)].map((m) => m[1]!.replace(/<[^>]*>/g, ""));
  test("a quote without a message to go to is no button", () => {
    const quote = { id: "", mine: false, text: "when?", fileName: null, gone: false };
    const none = bubble(msg(5, { quote }));
    expect(none).toContain("when?");
    expect(none).not.toContain("<button");
    expect(buttons(bubble(msg(5, { quote: { ...quote, id: "12" } })))).toEqual(["Anawhen?"]);
  });
  test("failed: Not sent and why; when that is not known, only what is", () => {
    const failed = (error: string, unsure?: boolean): ShownChatMessage => ({ ...msg(5, { mine: true, state: "failed" }), local: { key: "k", progress: null, error, url: null, unsure } });
    expect(buttons(bubble(failed("Not sure it was sent.", true)))).toEqual(["Not sure it was sent. Check now"]);
    expect(buttons(bubble(failed("No network.")))).toEqual(["Not sent (No network). Try again"]);
  });
  test("waiting: what goes on by itself stands under it, without a button", () => {
    const waiting = bubble({ ...msg(5, { mine: true, state: "waiting" }), local: { key: "k", progress: null, error: null, url: null, note: "Goes out when Telegram answers…" } });
    expect(waiting).toContain(">Goes out when Telegram answers…</p>");
    expect(buttons(waiting)).toEqual([]);
  });
});

// ------------------------------------------------------------ what his keys and clicks do

describe("writing", () => {
  test("half-typed text and its box stay when a message comes, and are there again after going back; another chat has its own", async () => {
    const s = server({ a: range(1, 3), b: [msg(1, { text: "from b" })] });
    const p = await page(s, "a");
    p.type("half");
    const box = p.one("textarea");
    s.messages.a!.push(msg(4));
    s.bump("a");
    await p.store.changed();
    await settle();
    expect(p.texts().at(-1)).toContain("text 4");
    expect(p.one("textarea") === box && box.getAttribute("value") !== "" && propsOf(box).value).toBe("half");
    flushSync(() => p.store.open("b"));
    expect(p.text()).not.toContain("text 1");
    expect(propsOf(p.one("textarea")).value).toBe("");
    await settle();
    flushSync(() => p.store.back());
    flushSync(() => p.store.open("a"));
    expect(propsOf(p.one("textarea")).value).toBe("half");
    expect([...drafts.keys()]).toEqual([`cm.draft.${chatDraftKeyOf("a")}`]);
  });

  test("Enter shows one message at once with the waiting sign, Enter again sends nothing more", async () => {
    const s = server({ a: range(1, 1) });
    let go = () => {};
    s.hold = new Promise((r) => { go = r; });
    const p = await page(s, "a");
    p.type("hello");
    p.key(p.one("textarea"), "Enter");
    p.key(p.one("textarea"), "Enter");
    expect(p.all("[data-tick=waiting]")).toHaveLength(1);
    expect(p.text()).toContain("hello");
    go();
    await settle();
    expect(s.bodies.map((b) => b.text)).toEqual(["hello"]);
    expect(p.all("[data-tick=sent]")).toHaveLength(1);
    expect(p.all("[data-tick=waiting]")).toHaveLength(0);
  });

  test("failed: the reason; Try again keeps the key; Discard takes it away", async () => {
    const s = server({ a: [] });
    s.sendFail = new FilesError("POST", "/", 500, "No", "failed");
    const p = await page(s, "a");
    p.type("hello");
    p.key(p.one("textarea"), "Enter");
    await settle();
    expect(p.text()).toMatch(/Not sent( \([^)]+\))?\. Try again/);
    const id = p.one("[data-people-msg]").getAttribute("data-people-msg")!;
    expect(p.menu(id)).toEqual(["Try again", "Copy", "Discard"]);
    p.press("Try again");
    await settle();
    expect(new Set(s.bodies.map((b) => b.key)).size).toBe(1);
    expect(s.bodies).toHaveLength(2);
    p.menu(id);
    p.press("Discard");
    expect(p.all("[data-people-msg]")).toHaveLength(0);
    expect(focused?.nodeName).toBe("TEXTAREA");
  });

  test("no connection: it waits and says so, without asking him anything", async () => {
    const s = server({ a: [] });
    s.sendFail = new FilesError("POST", "/", 503, "No", "offline");
    const p = await page(s, "a");
    p.type("hello");
    p.key(p.one("textarea"), "Enter");
    await settle();
    expect(p.text()).toContain("Goes out when Telegram answers…");
    expect(p.text()).not.toContain("Try again");
    expect(p.all("[data-tick=waiting]")).toHaveLength(1);
  });

  test("too long: the counter turns red, Send is off and Enter keeps the text", async () => {
    const s = server({ a: [] });
    const p = await page(s, "a");
    p.type("x".repeat(CHAT_TEXT_MAX));
    expect(p.text()).toContain("4,096 of 4,096 characters");
    expect(propsOf(p.one("[aria-label=Send]")).disabled).toBe(false);
    p.type("x".repeat(CHAT_TEXT_MAX + 1));
    expect(markupOf(p.box)).toMatch(/text-tone-danger-fg"[^>]*>4,097 of 4,096 characters/);
    expect(propsOf(p.one("[aria-label=Send]")).disabled).toBe(true);
    p.key(p.one("textarea"), "Enter");
    await settle();
    expect(s.bodies).toEqual([]);
    expect(CHAT_TEXT_MAX).toBeLessThan(DRAFT_MAX_CHARS);
  });

  test("a pasted file is ignored, pasted text is left to the browser", async () => {
    const p = await page(server({ a: [] }), "a");
    let stopped = false;
    const file = new File(["x"], "a.png", { type: "image/png" });
    propsOf(p.one("textarea")).onPaste({ clipboardData: { files: [file], items: [], types: ["Files"], getData: () => "" }, preventDefault() { stopped = true; } });
    expect(stopped).toBe(false);
  });

  test("Reply quotes a voice message by its word and goes out with its number", async () => {
    const s = server({ a: [msg(7, { text: "", media: { kind: "voice", name: null, size: null, seconds: 3 } })] });
    const p = await page(s, "a");
    expect(p.menu("t-7")).toEqual(["Reply"]);
    p.press("Reply");
    expect(p.one("[data-companion-row=never]").textContent).toContain("Voice message");
    p.type("ok");
    p.key(p.one("textarea"), "Enter");
    await settle();
    expect(s.bodies[0]).toMatchObject({ text: "ok", re: 7 });
    expect(p.all("[aria-label=Cancel reply]")).toHaveLength(0);
  });
  test("in a group the answer names the one who wrote it, not the group", async () => {
    const p = await page(server({ a: [msg(1, { from: BUDI })] }, [row("a", { kind: "group", name: "Team" })]), "a");
    p.menu("t-1");
    p.press("Reply");
    expect(p.one("[data-companion-row=never]").textContent).toContain("Budi");
    expect(p.one("[data-companion-row=never]").textContent).not.toContain("Team");
  });

  test("Telegram refuses him: the box goes, his message stays with the reason, the keys go to the messages", async () => {
    const s = server({ a: range(1, 1) });
    s.sendFail = new FilesError("POST", "/", 403, "No", "no-write");
    const p = await page(s, "a");
    p.type("hello");
    p.key(p.one("textarea"), "Enter");
    await settle();
    expect(p.all("textarea")).toHaveLength(0);
    expect(p.text()).toContain("hello");
    expect(focused?.getAttribute("role")).toBe("log");
  });
});

describe("Escape", () => {
  test("first the quote, then back; a menu and a large picture keep it", async () => {
    const s = server({ a: [msg(1), msg(2, { text: "", file: photo("a/2") })] });
    const p = await page(s, "a");
    p.menu("t-1");
    p.key(p.one("[role=menuitem]"), "Escape");
    expect(p.all("[role=menuitem]")).toHaveLength(0);
    for (const from of ["textarea", "[role=log]"]) {
      p.menu("t-1");
      p.press("Reply");
      expect(p.key(p.one(from), "Escape")).toBe(true);
      expect(p.all("[aria-label=Cancel reply]")).toHaveLength(0);
    }
    const urls = [spyOn(URL, "createObjectURL").mockReturnValue("blob:1"), spyOn(URL, "revokeObjectURL").mockImplementation(() => {})];
    await settle();
    p.press("Show picture photo.jpg large");
    expect(p.key(p.one("dialog"), "Escape")).toBe(false);
    expect(p.back.times).toBe(0);
    expect(p.key(p.one("textarea"), "Escape")).toBe(true);
    expect(p.back.times).toBe(1);
    flushSync(() => root!.unmount());
    root = null;
    for (const u of urls) u.mockRestore();
  });
  test("without a way back it is left alone", async () => {
    const p = await page(server({ a: range(1, 1) }), "a", { onBack: undefined });
    expect(p.key(p.one("textarea"), "Escape")).toBe(false);
  });
});

describe("moving through it", () => {
  test("200 messages: near the top the older ones load and the place stays", async () => {
    const s = server({ a: range(1, 200) });
    const p = await page(s, "a");
    const log = p.one("[role=log]");
    expect([p.all("[data-seq]").length, log.scrollTop]).toEqual([50, 50 * ROW_PX - BOX_PX]);
    log.scrollTop = 250;
    flushSync(() => propsOf(log).onScroll({}));
    expect(p.all("[aria-label=Go to the newest message]")).toHaveLength(1);
    await settle();
    expect(s.calls.at(-1)).toBe("page a before 151");
    expect([p.all("[data-seq]").length, log.scrollTop]).toEqual([100, 250 + 50 * ROW_PX]);
  });

  test("a click on a quote goes to its message, older pages included; one that is gone is said", async () => {
    const quote = (id: string) => ({ id, mine: false, text: `old ${id}`, fileName: null, gone: false });
    const s = server({ a: [...range(2, 118), msg(119, { quote: quote("5") }), msg(120, { quote: quote("1") })] });
    const p = await page(s, "a");
    const click = (i: number) => flushSync(() => propsOf(p.all("[aria-label=Go to the message from Chat a]")[i]!).onClick({}));
    click(0);
    await settle();
    expect(shownRow).toBe("t-5");
    expect(p.all("[data-people-msg=t-5]")[0]!.getAttribute("class")).toContain("bg-tone-info-bg");
    click(1);
    await settle();
    expect(p.one("[role=alert]").textContent).toBe("This message is gone");
  });

  test("the arrow keys walk the rows, Enter opens the options, not of Telegram's own line", async () => {
    const p = await page(server({ a: [msg(1, { text: "", event: { what: "created", who: "Ana", text: null, seconds: null } }), msg(2), msg(3)] }), "a");
    const at = () => focused?.getAttribute("data-people-msg");
    p.key(p.one("[role=log]"), "ArrowUp");
    expect(at()).toBe("t-3");
    p.key(focused!, "Home");
    expect(at()).toBe("t-1");
    p.key(focused!, "Enter");
    expect(p.all("[role=menuitem]")).toHaveLength(0);
    p.key(focused!, "ArrowDown");
    p.key(focused!, "Enter");
    expect(p.all("[role=menuitem]").map((i) => i.textContent)).toEqual(["Reply", "Copy"]);
  });

  test("read only while the page is in front; it goes out once he is back", async () => {
    const s = server({ a: range(1, 5) });
    s.firstUnread = 4;
    front = false;
    const p = await page(s, "a");
    expect(p.text()).toContain("2 new messages");
    await Bun.sleep(300);
    expect(s.calls.filter((c) => c.startsWith("read"))).toEqual([]);
    front = true;
    for (const f of listeners.get("focus") ?? []) f();
    await Bun.sleep(300);
    expect(s.calls.filter((c) => c.startsWith("read"))).toEqual(["read a 5"]);
  });
  test("unread or only marked, with no first unread message known: read; neither: never", async () => {
    for (const [o, read] of [[{ unread: 2 }, ["read a 5"]], [{ marked: true }, ["read a 5"]], [{}, []]] as const) {
      const s = server({ a: range(1, 5) }, [row("a", o)]);
      await page(s, "a");
      await Bun.sleep(300);
      expect(s.calls.filter((c) => c.startsWith("read"))).toEqual([...read]);
      flushSync(() => root!.unmount());
      root = null;
    }
  });
});

test("a row draws again only when its own message changed", () => {
  let drawn = 0;
  // `forwarded` is read by the drawing of a bubble and by nothing else.
  const counted = (seq: number) => Object.defineProperty(msg(seq), "forwarded", { enumerable: true, get: () => { drawn++; return null; } });
  const messages = [counted(1), counted(2)];
  const box = tinyBox();
  root = createRoot(box);
  const draw = (list: ShownChatMessage[], o: Partial<ChatsView> = {}) => flushSync(() => root!.render(h(ChatsThread as ComponentType<ChatsThreadProps>, { view: viewOf(threadOf(list), o), store: idle })));
  draw(messages);
  const first = drawn;
  expect(first).toBeGreaterThan(0);
  draw([...messages], { okAt: 5 });
  expect(drawn).toBe(first);
  draw([...messages, msg(3, { mine: true, state: "sent" })]);
  expect(drawn - first).toBeLessThanOrEqual(1); // the last one before it hands the Tab stop on
});
