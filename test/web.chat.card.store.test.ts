// The store behind the owner's Telegram conversations in the Messages card, against a small server made of an array.
import { afterEach, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { CHATS_BEAT_MS, CHAT_PAGE, type ChatMessage, type ChatRow, type ChatsError, type ChatsState, type ChatSendBody } from "../src/chats/chats.types.ts";
import { setCurrentLang } from "../src/lang/lang.ts";
import { saveDraft } from "../src/web/lib/chat.draft.ts";
import type { ChatsApi } from "../src/web/lib/chats.client.ts";
import { CHATS_SAY } from "../src/web/lib/chats.say.ts";
import { ChatsStore, mergeChatPage, PHOTOS_MAX, QUICK_MS, READ_GAP_MS, RESEND_FOR_MS, RESEND_MS } from "../src/web/lib/chats.store.ts";
import { FilesError } from "../src/web/lib/workspace.files.ts";

const row = (id: string, o: Partial<ChatRow> = {}): ChatRow => ({ id, name: `Chat ${id}`, kind: "person", unread: 0, marked: false, muted: false, pinned: false, topics: false, canSend: true, avatar: null, web: `https://web.telegram.org/a/#${id}`, rev: 1, last: null, ...o });
const msg = (seq: number, o: Partial<ChatMessage> = {}): ChatMessage => ({ id: String(seq), mine: false, seq, at: seq * 1000, kind: "msg", text: `text ${seq}`, quote: null, file: null, state: null, from: null, quoteFrom: null, quoteMedia: null, forwarded: null, edited: false, media: null, event: null, ...o });
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => msg(a + i));
const refuse = (code: ChatsError["code"], status = 409, body: object = {}) => new FilesError("POST", "/", status, "No", code, { error: "No", code, ...body });
const NO_ANSWER = () => new FilesError("GET", "/", 0, "The dashboard did not answer", "network");

function server(messages: Record<string, ChatMessage[]> = {}, rows = Object.keys(messages).map((id) => row(id))) {
  const s = {
    messages, rows, state: null as ChatsState | null, firstUnread: null as number | null,
    calls: [] as string[], bodies: [] as ChatSendBody[], fail: null as unknown, sendFail: null as unknown, /** Refusals of the next tries, one each. */ sendFails: [] as unknown[], photos: 0,
    /** Awaited before a page or a sent message is answered. */
    hold: null as Promise<void> | null,
  };
  const ready = (): ChatsState => s.state ?? { step: "ready", me: { id: "1", name: "Me" }, chats: s.rows.map((r) => ({ ...r })), unread: s.rows.reduce((n, r) => n + (r.muted ? 0 : r.unread), 0), since: null };
  const say = (what: string) => { s.calls.push(what); if (s.fail) throw s.fail; };
  const api: ChatsApi = {
    async state() { say("state"); return ready(); },
    async page(chat, before = Infinity) {
      say(`page ${chat}${before === Infinity ? "" : ` before ${before}`}`);
      const all = (s.messages[chat] ?? []).filter((m) => m.seq < before);
      const answer = { chat: { ...s.rows.find((r) => r.id === chat)! }, messages: structuredClone(all.slice(-CHAT_PAGE)), more: all.length > CHAT_PAGE, firstUnread: before === Infinity ? s.firstUnread : null };
      await s.hold;
      return answer;
    },
    async send(chat, body) {
      say(`send ${chat}`);
      s.bodies.push(body);
      await s.hold;
      const refused = s.sendFails.shift() ?? s.sendFail;
      if (refused) throw refused;
      const message = msg((s.messages[chat]!.at(-1)?.seq ?? 0) + 1, { mine: true, text: body.text, state: "sent" });
      s.messages[chat]!.push(message);
      bump(chat);
      return { message };
    },
    async read(chat, upTo) { say(`read ${chat} ${upTo}`); return { unread: 0 }; },
    async link() { say("link"); return { step: "start" }; },
    async password() { say("password"); return { step: "connecting" }; },
    async unlink() { say("unlink"); return { step: "unlinked", app: true, ended: false }; },
    async avatar(chat, v) { say(`avatar ${chat} ${v}`); return new Blob([v]); },
    async photo(file) { say(`photo ${file}`); s.photos++; return new Blob([file]); },
  };
  const bump = (chat: string) => { s.rows = s.rows.map((r) => (r.id === chat ? { ...r, rev: r.rev + 1 } : r)); };
  return Object.assign(s, { api, bump });
}
/** The beat and the clock in the test's hands. */
function made(s: ReturnType<typeof server>) {
  const p = { started: 0, stopped: 0, ms: 0 };
  const poll = ((_fn: () => void, ms: number) => { p.started++; p.ms = ms; return () => { p.stopped++; }; }) as never;
  const waits: { fn: () => void; ms: number }[] = [];
  const look = { on: true };
  const store = new ChatsStore(s.api, poll, { set: (fn, ms) => waits.push({ fn, ms }), clear: () => {} }, () => look.on);
  return { store, p, waits, look };
}
const settle = async () => { for (let i = 0; i < 3; i++) { for (let j = 0; j < 40; j++) await Promise.resolve(); await Bun.sleep(0); } };
const texts = (store: ChatsStore) => store.snapshot().thread!.messages.map((m) => m.text);
const last = (store: ChatsStore) => store.snapshot().thread!.messages.at(-1)!;

let made_: string[] = [];
let freed: string[] = [];
const spies: { mockRestore(): void }[] = [];
beforeEach(() => {
  made_ = []; freed = [];
  spies.push(spyOn(URL, "createObjectURL").mockImplementation(() => { made_.push(`blob:${made_.length}`); return made_.at(-1)!; }));
  spies.push(spyOn(URL, "revokeObjectURL").mockImplementation((u) => { freed.push(u); }));
});
afterEach(() => { for (const spy of spies.splice(0)) spy.mockRestore(); setCurrentLang("en"); setSystemTime(); });

test("it asks when first used, every 2 s while he signs in, else on the slow beat, and stops with the last user", async () => {
  const s = server();
  s.state = { step: "scan", url: "tg://login", until: 1 };
  const { store, p } = made(s);
  const stop = [store.watch(), store.watch()];
  await settle();
  expect(s.calls.every((c) => c === "state")).toBe(true);
  expect(p.ms).toBe(QUICK_MS);
  s.state = null;
  await store.changed();
  expect(p.ms).toBe(CHATS_BEAT_MS);
  stop[0]!();
  expect(p.stopped).toBe(p.started - 1);
  stop[1]!();
  expect([p.stopped, store.watched]).toEqual([p.started, false]);
});

test("an answer that says the same tells nobody; a changed row leaves the others' objects alone", async () => {
  const s = server({ a: [], b: [] });
  const { store } = made(s);
  await store.changed();
  const before = store.snapshot();
  let told = 0;
  store.subscribe(() => told++);
  await store.changed();
  expect([told, store.snapshot() === before]).toEqual([0, true]);
  s.bump("a");
  await store.changed();
  const rows = (v: typeof before) => (v.state as Extract<ChatsState, { step: "ready" }>).chats;
  expect(rows(store.snapshot())[0]).not.toBe(rows(before)[0]!);
  expect(rows(store.snapshot())[1]).toBe(rows(before)[1]!);
});

test("an open conversation is read again only when its rev changed", async () => {
  const s = server({ a: range(1, 3), b: range(1, 2) });
  const { store } = made(s);
  await store.changed();
  store.open("a");
  await settle();
  expect([texts(store).length, store.snapshot().thread!.loaded]).toEqual([3, true]);
  s.calls = [];
  s.bump("b");
  await store.changed();
  expect(s.calls).toEqual(["state"]);
  s.messages.a!.push(msg(4));
  s.bump("a");
  await store.changed();
  expect(s.calls).toEqual(["state", "state", "page a"]);
  expect(texts(store)).toHaveLength(4);
});

test("a late answer of the chat he left never shows in the one he opened", async () => {
  const s = server({ a: range(1, 3), b: [msg(9, { text: "b's" })] });
  const { store } = made(s);
  await store.changed();
  let let_go = () => {};
  s.hold = new Promise((r) => { let_go = r; });
  store.open("a");
  await settle();
  store.open("b");
  expect(store.snapshot().thread).toMatchObject({ chat: "b", messages: [], loaded: false });
  s.hold = null;
  let_go();
  await settle();
  expect(texts(store)).toEqual(["b's"]);
});

test("a sent message shows at once, goes out once with a 32-hex key, and becomes the server's", async () => {
  const s = server({ a: range(1, 2) });
  const { store } = made(s);
  await store.changed();
  store.open("a");
  await settle();
  store.send("a", "hello", store.snapshot().thread!.messages[0]);
  expect(last(store)).toMatchObject({ text: "hello", state: "waiting", quote: { id: "1", text: "text 1" } });
  await settle();
  expect(s.bodies).toHaveLength(1);
  expect(s.bodies[0]).toMatchObject({ text: "hello", re: 1 });
  expect(s.bodies[0]!.key).toMatch(/^[0-9a-f]{32}$/);
  expect(last(store)).toMatchObject({ id: "3", state: "sent" });
  expect(last(store).local).toBeUndefined();
  expect(texts(store)).toEqual(["text 1", "text 2", "hello"]);
});

test("not sent: Try again uses the same key, Discard takes it away", async () => {
  const s = server({ a: [] });
  const { store } = made(s);
  await store.changed();
  store.open("a");
  await settle();
  s.sendFail = refuse("failed", 500);
  store.send("a", "one");
  await settle();
  expect(last(store)).toMatchObject({ state: "failed", text: "one" });
  store.back();
  store.open("a"); // it is still there after going back
  await settle();
  expect(last(store).state).toBe("failed");
  s.sendFail = null;
  store.retry("a", last(store).local!.key);
  store.retry("a", last(store).local!.key); // twice quickly
  await settle();
  expect(s.bodies.map((b) => b.key)).toEqual([s.bodies[0]!.key, s.bodies[0]!.key]);
  expect(texts(store)).toEqual(["one"]);
  s.sendFail = refuse("failed", 500);
  store.send("a", "two");
  await settle();
  store.discard("a", last(store).local!.key);
  expect(texts(store)).toEqual(["one"]);
});

test("why it was not sent: a time to wait, no connection, no right to write", async () => {
  const s = server({ a: [] });
  const { store, waits } = made(s);
  await store.changed();
  store.open("a");
  await settle();
  const why = async (e: unknown) => {
    s.sendFail = e;
    store.send("a", "x");
    await settle();
    if (last(store).state === "waiting") await giveUp(waits);
    return last(store).local!.error!;
  };
  const until = new Date(2027, 0, 1, 14, 5).getTime();
  expect(await why(refuse("wait", 429, { until }))).toMatch(/wait until .*0?[25][:.]05|wait until 14[:.]05/);
  expect(await why(refuse("wait", 429))).toBe(CHATS_SAY().waitSoon);
  setCurrentLang("id");
  expect(await why(refuse("offline", 503))).toBe("Telegram tidak bisa dihubungi");
  expect(store.snapshot().thread!.noWrite).toBe(false);
  await why(refuse("no-write", 403));
  expect(store.snapshot().thread!.noWrite).toBe(true);
});

test("200 messages load back page by page without losing or repeating one, and a frame keeps the older ones", async () => {
  const s = server({ a: range(1, 200) });
  const { store } = made(s);
  await store.changed();
  store.open("a");
  await settle();
  expect(texts(store)).toHaveLength(CHAT_PAGE);
  const shown = last(store);
  await Promise.all([store.older(), store.older()]); // one at a time
  expect(texts(store)).toHaveLength(2 * CHAT_PAGE);
  await store.older();
  await store.older();
  expect(store.snapshot().thread!.messages.map((m) => m.seq)).toEqual(range(1, 200).map((m) => m.seq));
  expect(store.snapshot().thread!.more).toBe(false);
  s.messages.a!.push(msg(201));
  s.bump("a");
  await store.changed();
  expect(texts(store)).toHaveLength(201);
  expect(store.snapshot().thread!.messages[199]).toBe(shown);
});

test("a quoted message is reached further back; a missing one is told", async () => {
  const s = server({ a: range(1, 120) });
  const { store } = made(s);
  await store.changed();
  store.open("a");
  await settle();
  expect(await store.reach((m) => m.id === "5")).toBe(true);
  expect(await store.reach((m) => m.id === "gone")).toBe(false);
});

test("a quote tapped while an older page is on its way waits for that page instead of saying that it is gone", async () => {
  const s = server({ a: range(1, 120), b: range(1, 120) });
  const { store } = made(s);
  await store.changed();
  store.open("a");
  await settle();
  let let_go = () => {};
  s.hold = new Promise((r) => { let_go = r; });
  s.calls = [];
  void store.older();
  const found = store.reach((m) => m.id === "25");
  await settle();
  expect(s.calls).toEqual(["page a before 71"]);
  s.hold = null;
  let_go();
  expect(await found).toBe(true);
  // A page still on its way for the chat he left does not hold up the next one.
  store.open("b");
  await settle();
  s.hold = new Promise(() => {});
  void store.older();
  s.hold = null;
  store.open("a");
  await settle();
  await store.older();
  expect(texts(store)).toHaveLength(2 * CHAT_PAGE);
});

test("the first look goes back to the first unread message", async () => {
  const s = server({ a: range(1, 120) });
  s.firstUnread = 30;
  const { store } = made(s);
  await store.changed();
  store.open("a");
  await settle();
  expect(store.snapshot().thread).toMatchObject({ loaded: true, firstUnread: 30 });
  expect(store.snapshot().thread!.messages.some((m) => m.seq === 30)).toBe(true);
});

test("read goes out for the open conversation only, while he looks, the newest at most once a second", async () => {
  const s = server({ a: range(1, 9), b: range(1, 9) });
  const { store, waits, look } = made(s);
  await store.changed();
  const reads = () => s.calls.filter((c) => c.startsWith("read"));
  store.seen("a", 3); // only in the list
  store.open("a");
  await settle();
  store.seen("b", 3); // another one is open
  look.on = false;
  store.seen("a", 3); // the tab is hidden
  expect(reads()).toEqual([]);
  look.on = true;
  store.seen("a", 3);
  store.seen("a", 5);
  store.seen("a", 7);
  store.seen("a", 6);
  expect(reads()).toEqual(["read a 3"]);
  expect(waits.map((w) => w.ms)).toEqual([READ_GAP_MS]);
  waits.shift()!.fn();
  expect(reads()).toEqual(["read a 3", "read a 7"]);
  store.seen("a", 9);
  look.on = false;
  waits.shift()!.fn(); // hidden meanwhile
  expect(reads()).toHaveLength(2);
  await settle();
});

test("a read that did not get through goes out again with the slow beat, not every second", async () => {
  const s = server({ a: range(1, 9) });
  const { store, waits } = made(s);
  await store.changed();
  store.open("a");
  await settle();
  const reads = () => s.calls.filter((c) => c.startsWith("read"));
  s.fail = refuse("offline", 503);
  store.seen("a", 9);
  await settle();
  expect(reads()).toEqual(["read a 9"]);
  expect(waits.map((w) => w.ms)).toEqual([READ_GAP_MS, CHATS_BEAT_MS]);
  s.fail = null;
  waits.at(-1)!.fn();
  await settle();
  expect(reads()).toEqual(["read a 9", "read a 9"]);
});

test("signed out on his phone: the conversation closes, messages and pictures are gone", async () => {
  const s = server({ a: range(1, 3) }, [row("a", { avatar: "v1" })]);
  const { store } = made(s);
  await store.changed();
  store.wantFace(row("a", { avatar: "v1" }));
  store.open("a");
  await settle();
  expect(store.snapshot().faces.get("a@v1")).toBe("blob:0");
  s.state = { step: "unlinked", app: true, ended: true };
  await store.changed();
  expect(store.snapshot()).toMatchObject({ state: { step: "unlinked", ended: true }, thread: null });
  expect([store.snapshot().faces.size, freed]).toEqual([0, ["blob:0"]]);
});

test("the server is gone: the last list and the open conversation stay, with the time of the last answer", async () => {
  const s = server({ a: range(1, 3) });
  const { store } = made(s);
  await store.changed();
  store.open("a");
  await settle();
  s.fail = NO_ANSWER();
  await store.changed();
  expect(store.snapshot()).toMatchObject({ state: { step: "ready" }, trouble: { kind: "offline" }, thread: { chat: "a" } });
  expect(store.snapshot().okAt).toBeGreaterThan(0);
  s.fail = null;
  await store.changed();
  expect(store.snapshot().trouble).toBeNull();
});

test("privacy mode forgets everything, whichever call hears of it; a page that may not see them says absent", async () => {
  const s = server({ a: range(1, 3) });
  const { store } = made(s);
  await store.changed();
  store.open("a");
  await settle();
  s.sendFail = refuse("privacy", 403);
  store.send("a", "x");
  await settle();
  expect(store.snapshot()).toMatchObject({ state: null, thread: null, trouble: { kind: "privacy" } });
  s.fail = refuse("agent", 403);
  await store.changed();
  expect(store.snapshot()).toMatchObject({ state: null, trouble: { kind: "absent" } });
});

test("a round picture is asked for once, a new one replaces it and frees the old", async () => {
  const s = server({ a: [] }, [row("a", { avatar: "v1" })]);
  const { store } = made(s);
  await store.changed();
  store.wantFace(s.rows[0]!);
  store.wantFace(s.rows[0]!);
  store.wantFace(row("b")); // no picture
  await settle();
  expect(s.calls.filter((c) => c.startsWith("avatar"))).toEqual(["avatar a v1"]);
  s.rows = [row("a", { avatar: "v2" })];
  await store.changed();
  store.wantFace(s.rows[0]!);
  await settle();
  expect([[...store.snapshot().faces], freed]).toEqual([[["a@v2", "blob:1"]], ["blob:0"]]);
});

test("photos are kept, the one used longest ago goes first", async () => {
  const s = server();
  const { store } = made(s);
  for (let i = 0; i < PHOTOS_MAX; i++) await store.photo(`a/${i}`);
  await store.photo("a/0"); // used again
  await store.photo("a/new"); // drops a/1
  expect(s.photos).toBe(PHOTOS_MAX + 1);
  await store.photo("a/0");
  expect(s.photos).toBe(PHOTOS_MAX + 1);
  await store.photo("a/1");
  expect(s.photos).toBe(PHOTOS_MAX + 2);
});

test("signing in and out take the server's answer at once", async () => {
  const s = server();
  const { store, p } = made(s);
  store.watch();
  await settle();
  await store.link({});
  expect([store.snapshot().state, p.ms]).toEqual([{ step: "start" }, QUICK_MS]);
  await store.unlink();
  expect(store.snapshot().state).toMatchObject({ step: "unlinked" });
  s.fail = refuse("failed", 500);
  expect(store.password("test-only")).rejects.toThrow();
});

const WATCHED = () => refuse("agent", 409);
const UNSURE = () => refuse("unsure", 504);
/** The conversation "a", open. */
async function opened(s: ReturnType<typeof server>) {
  const all = made(s);
  await all.store.changed();
  all.store.open("a");
  await settle();
  return all;
}

test("an agent's browser is open: nothing of the chats stays, it asks every 10 s, then the same conversation is back with the message that failed", async () => {
  const s = server({ a: range(1, 3) }, [row("a", { avatar: "v1" })]);
  const { store, p } = await opened(s);
  store.watch();
  store.wantFace(s.rows[0]!);
  s.sendFail = refuse("failed", 500);
  store.send("a", "kept");
  await settle();
  const usual = p.ms;
  s.fail = WATCHED();
  await store.changed();
  expect(store.snapshot()).toMatchObject({ state: null, thread: null, trouble: { kind: "watched" } });
  expect([store.snapshot().faces.size, freed, p.ms]).toEqual([0, ["blob:0"], 10_000]);
  await store.changed(); // still open
  s.fail = null;
  await store.changed();
  await settle();
  expect(store.snapshot()).toMatchObject({ state: { step: "ready" }, trouble: null, thread: { chat: "a", loaded: true } });
  expect(last(store)).toMatchObject({ text: "kept", state: "failed" });
  expect(p.ms).toBe(usual);
});

test("hidden: a conversation he had left, or left for another one meanwhile, does not open by itself", async () => {
  const s = server({ a: range(1, 3), b: range(1, 2) });
  const { store } = await opened(s);
  store.back();
  s.fail = WATCHED();
  await store.changed();
  expect(store.snapshot().trouble).toEqual({ kind: "watched" });
  s.fail = null;
  await store.changed();
  expect(store.snapshot().thread).toBeNull();
  store.open("a");
  await settle();
  s.fail = WATCHED();
  await store.changed();
  store.open("b");
  await settle();
  s.fail = null;
  await store.changed();
  await settle();
  expect(store.snapshot().thread?.chat).not.toBe("a");
});

test("a round picture refused by an agent's browser is asked for again afterwards", async () => {
  const s = server({ a: [] }, [row("a", { avatar: "v1" })]);
  const { store } = made(s);
  await store.changed();
  s.fail = WATCHED();
  store.wantFace(s.rows[0]!);
  await settle();
  expect(store.snapshot().trouble).toEqual({ kind: "watched" });
  s.fail = null;
  await store.changed();
  store.wantFace(s.rows[0]!);
  await settle();
  expect(store.snapshot().faces.size).toBe(1);
});

test("sent while an agent's browser is open: not sent, with the reason, and Try again works afterwards", async () => {
  const s = server({ a: [] });
  const { store } = await opened(s);
  s.sendFails = [WATCHED(), WATCHED()];
  s.fail = null;
  store.send("a", "one");
  store.send("a", "two");
  const state = s.api.state;
  s.api.state = async () => { throw WATCHED(); };
  await settle();
  expect(store.snapshot()).toMatchObject({ state: null, thread: null, trouble: { kind: "watched" } });
  s.api.state = state;
  await store.changed();
  await settle();
  expect(texts(store)).toEqual(["one", "two"]);
  expect(last(store)).toMatchObject({ state: "failed", local: { error: "An agent's browser was open" } });
  const [one, two] = store.snapshot().thread!.messages.map((m) => m.local!.key);
  store.retry("a", one!);
  store.retry("a", two!);
  await settle();
  expect(store.snapshot().thread!.messages.map((m) => [m.text, m.state])).toEqual([["one", "sent"], ["two", "sent"]]);
  expect(s.bodies.map((b) => b.key)).toEqual([one!, two!, one!, two!]);
});

test("privacy mode and a page that may not see them: what was open or failed does not come back", async () => {
  for (const code of ["privacy", "agent"] as const) {
    const s = server({ a: [] });
    const { store } = await opened(s);
    s.sendFail = refuse("failed", 500);
    store.send("a", "x");
    await settle();
    s.fail = refuse(code, 403);
    await store.changed();
    expect(store.snapshot()).toMatchObject({ state: null, thread: null, trouble: { kind: code === "agent" ? "absent" : "privacy" } });
    s.fail = null;
    await store.changed();
    expect(store.snapshot().thread).toBeNull();
    store.open("a");
    await settle();
    expect(texts(store)).toEqual([]);
  }
});

test("80 unread: pages back until the first unread one; 201 unread: no extra page and it opens at the newest", async () => {
  const far = async (unread: number, firstUnread: number, n = 300) => {
    const s = server({ a: range(1, n) }, [row("a", { unread })]);
    s.firstUnread = firstUnread;
    const { store } = await opened(s);
    return { thread: store.snapshot().thread!, pages: s.calls.filter((c) => c.startsWith("page")), s, store };
  };
  const near = await far(80, 221);
  expect([near.thread.firstUnread, near.thread.loaded, near.pages]).toEqual([221, true, ["page a", "page a before 251"]]);
  expect(near.thread.messages.some((m) => m.seq === 221)).toBe(true);
  expect((await far(200, 101)).thread.firstUnread).toBe(101);
  const away = await far(201, 100);
  expect([away.thread.firstUnread, away.thread.loaded, away.pages]).toEqual([null, true, ["page a"]]);
  away.s.bump("a"); // a frame does not bring the far number back
  await away.store.changed();
  expect(away.store.snapshot().thread!.firstUnread).toBeNull();
  // Nothing older exists: the number after the last read one needs no message of its own.
  expect((await far(40, 0, 40)).thread.firstUnread).toBe(0);
});

test("the first unread one was not reached: it opens at the newest", async () => {
  const s = server({ a: range(1, 300) }, [row("a", { unread: 120 })]);
  s.firstUnread = 181;
  const page = s.api.page;
  s.api.page = async (chat, before) => { if (before !== undefined) throw refuse("offline", 503); return page(chat); };
  const { store } = await opened(s);
  expect(store.snapshot().thread).toMatchObject({ firstUnread: null, loaded: true });
});

/** The pause before the next try is over; says how long it was. */
async function pause(waits: ReturnType<typeof made>["waits"]) {
  const i = waits.findIndex((w) => (RESEND_MS as readonly number[]).includes(w.ms));
  if (i < 0) return undefined;
  const [w] = waits.splice(i, 1);
  w!.fn();
  await settle();
  return w!.ms;
}
/** The try after the next pause is the last one: its time is over. */
async function giveUp(waits: ReturnType<typeof made>["waits"]) {
  setSystemTime(new Date(Date.now() + RESEND_FOR_MS + 1));
  await pause(waits);
}
const notes = (store: ChatsStore) => store.snapshot().thread!.messages.filter((m) => m.local).map((m) => m.local!.note ?? null);

test("no connection: tried again by itself with the same key after 2 s, saying what goes on", async () => {
  for (const [first, en, id] of [
    [UNSURE(), "Checking whether it was sent…", "Memeriksa apakah sudah terkirim…"],
    [NO_ANSWER(), "Checking whether it was sent…", "Memeriksa apakah sudah terkirim…"],
    [refuse("offline", 503), "Goes out when Telegram answers…", "Dikirim begitu Telegram menjawab…"],
  ] as const) {
    for (const lang of ["en", "id"] as const) {
      setCurrentLang(lang);
      const s = server({ a: [] });
      const { store, waits } = await opened(s);
      s.sendFails = [first];
      store.send("a", "one");
      expect(notes(store)).toEqual([null]);
      await settle();
      expect([s.bodies.length, texts(store), last(store).state, notes(store)]).toEqual([1, ["one"], "waiting", [lang === "en" ? en : id]]);
      expect(store.snapshot().unsent?.size ?? 0).toBe(0);
      expect(await pause(waits)).toBe(RESEND_MS[0]);
      expect([s.bodies.length, texts(store), last(store).state, notes(store), new Set(s.bodies.map((b) => b.key)).size]).toEqual([2, ["one"], "sent", [], 1]);
    }
  }
});

test("the pauses grow to 15 s; after 120 s it failed, unsure only if a try may have arrived; Try again has a new 120 s", async () => {
  for (const [code, local] of [["unsure", { unsure: true, error: "Not sure it was sent.", note: null }], ["offline", { unsure: false, error: "Telegram can't be reached", note: null }]] as const) {
    setSystemTime(new Date(2027, 0, 1));
    const s = server({ a: [] });
    const { store, waits } = await opened(s);
    s.sendFail = refuse(code, 503);
    store.send("a", "one");
    await settle();
    const pauses = [];
    for (let i = 0; i < 5; i++) pauses.push(await pause(waits));
    expect(pauses).toEqual([2_000, 5_000, 10_000, 15_000, 15_000]);
    expect(last(store).state).toBe("waiting");
    await giveUp(waits);
    expect(last(store)).toMatchObject({ state: "failed", local });
    expect([s.bodies.length, await pause(waits)]).toEqual([7, undefined]);
    store.retry("a", last(store).local!.key);
    await settle();
    expect([last(store).state, notes(store).every(Boolean)]).toEqual(["waiting", true]);
    s.sendFail = null;
    expect(await pause(waits)).toBe(RESEND_MS[0]);
    expect([last(store).state, new Set(s.bodies.map((b) => b.key)).size]).toEqual(["sent", 1]);
  }
});

test("once a try may have arrived, what stops it later does not make it surer", async () => {
  const s = server({ a: [] });
  const { store, waits } = await opened(s);
  s.sendFails = [UNSURE(), refuse("failed", 500)];
  store.send("a", "one");
  await settle();
  await pause(waits);
  expect(last(store)).toMatchObject({ state: "failed", local: { unsure: true, error: "Not sure it was sent." } });
});

test("a refusal that trying cannot help fails at once", async () => {
  for (const code of ["wait", "too-long", "no-write", "failed", "agent"] as const) {
    const s = server({ a: [] });
    const { store, waits } = await opened(s);
    s.sendFail = refuse(code, code === "agent" ? 403 : 409);
    store.send("a", "one");
    await settle();
    if (code !== "agent") expect(last(store).state).toBe("failed");
    expect([s.bodies.length, await pause(waits)]).toEqual([1, undefined]);
  }
});

test("written while offline: they go out in order, and one whose 120 s are over gets its one try", async () => {
  setSystemTime(new Date(2027, 0, 1));
  const s = server({ a: [] });
  const { store, waits } = await opened(s);
  s.sendFails = [refuse("offline", 503)];
  store.send("a", "one");
  store.send("a", "two");
  await settle();
  expect([s.bodies.map((b) => b.text), notes(store)]).toEqual([["one"], ["Goes out when Telegram answers…", null]]);
  await pause(waits);
  expect([s.bodies.map((b) => b.text), texts(store)]).toEqual([["one", "one", "two"], ["one", "two"]]);
  s.sendFail = refuse("offline", 503);
  s.bodies.length = 0;
  store.send("a", "three");
  store.send("a", "four");
  await settle();
  await giveUp(waits);
  expect(s.bodies.map((b) => b.text)).toEqual(["three", "three", "four"]);
  expect(store.snapshot().thread!.messages.slice(-2).map((m) => m.state)).toEqual(["failed", "failed"]);
  expect(await pause(waits)).toBeUndefined();
});

test("between two tries the conversation holds it: shown once, never posted again; the list is read meanwhile", async () => {
  const s = server({ a: [] });
  const { store, waits } = await opened(s);
  s.sendFails = [UNSURE()];
  store.send("a", "one");
  await settle();
  s.calls = [];
  s.messages.a!.push(msg(1, { mine: true, text: "one", state: "sent" })); // it had arrived
  s.bump("a");
  await store.changed();
  expect(s.calls).toEqual(["state", "page a"]);
  expect(store.snapshot().thread!.messages.map((m) => [m.id, m.state])).toEqual([["1", "sent"]]);
  await pause(waits);
  expect([s.bodies.length, texts(store)]).toEqual([1, ["one"]]);
});

test("a try that runs is not taken by what is read; once refused it is", async () => {
  const s = server({ a: [] });
  const { store, waits } = await opened(s);
  s.sendFails = [UNSURE(), UNSURE()];
  store.send("a", "one");
  await settle();
  let let_go = () => {};
  s.hold = new Promise((r) => { let_go = r; });
  await pause(waits);
  s.hold = null;
  s.messages.a!.push(msg(1, { mine: true, text: "one", state: "sent" }));
  s.bump("a");
  const read = store.changed(); // waits for the try that runs
  await settle();
  expect([texts(store), last(store).state]).toEqual([["one"], "waiting"]);
  let_go();
  await read;
  await settle();
  expect(store.snapshot().thread!.messages.map((m) => m.id)).toEqual(["1"]);
  await pause(waits); // the loop wakes and ends
  expect([s.bodies.length, await pause(waits)]).toEqual([2, undefined]);
});

test("discarded or signed out between two tries: no further post", async () => {
  for (const end of ["discard", "unlink"] as const) {
    const s = server({ a: [] });
    const { store, waits } = await opened(s);
    s.sendFails = [UNSURE()];
    store.send("a", "one");
    await settle();
    if (end === "discard") store.discard("a", last(store).local!.key);
    else await store.unlink();
    await pause(waits);
    expect([store.snapshot().thread?.messages ?? [], s.bodies.length, store.snapshot().unsent?.size ?? 0]).toEqual([[], 1, 0]);
  }
});

test("one that may have been sent and then stands in the conversation is shown once; the same words sent otherwise do not take it away", async () => {
  const s = server({ a: [msg(1, { mine: true, text: "ok" })] });
  const { store, waits } = await opened(s);
  s.sendFails = [UNSURE(), UNSURE()];
  store.send("a", "ok");
  await settle();
  await giveUp(waits);
  store.send("a", "ok"); // a second one, which arrives
  await settle();
  expect(store.snapshot().thread!.messages.map((m) => m.state)).toEqual([null, "sent", "failed"]);
  s.messages.a!.push(msg(3, { mine: true, text: "ok", state: "sent" })); // the first one was there after all
  s.bump("a");
  await store.changed();
  expect(store.snapshot().thread!.messages.map((m) => [m.id, m.state])).toEqual([["1", null], ["2", "sent"], ["3", "sent"]]);
  expect(store.snapshot().unsent?.size ?? 0).toBe(0);
});

test("discarded during the second try it stays discarded", async () => {
  const s = server({ a: [] });
  const { store, waits } = await opened(s);
  let let_go = () => {};
  s.sendFails = [UNSURE(), UNSURE()];
  store.send("a", "one");
  await settle();
  s.hold = new Promise((r) => { let_go = r; });
  await pause(waits);
  expect([s.bodies.length, last(store).state]).toEqual([2, "waiting"]);
  store.discard("a", last(store).local!.key);
  let_go();
  await settle();
  expect([texts(store), s.bodies.length, await pause(waits)]).toEqual([[], 2, undefined]);
});

test("the chats that hold a failed message are known wherever he is, until it is sent or discarded", async () => {
  const s = server({ a: [], b: [] });
  const { store, waits } = await opened(s);
  const marks = () => [...store.snapshot().unsent ?? []];
  s.sendFail = refuse("failed", 500);
  store.send("a", "one");
  store.open("b");
  await settle();
  expect(marks()).toEqual([["a", "failed"]]);
  store.back();
  expect(marks()).toEqual([["a", "failed"]]);
  s.sendFail = null;
  store.open("a");
  await settle();
  store.retry("a", last(store).local!.key);
  await settle();
  expect(marks()).toEqual([]);
  s.sendFails = [UNSURE(), UNSURE()];
  store.send("a", "two");
  await settle();
  await giveUp(waits);
  expect(marks()).toEqual([["a", "unsure"]]);
  s.sendFails = [refuse("failed", 500)];
  store.send("a", "three");
  await settle();
  expect(marks()).toEqual([["a", "failed"]]); // the surer one
  for (const m of store.snapshot().thread!.messages) if (m.local) store.discard("a", m.local.key);
  expect(marks()).toEqual([]);
});

test("Disconnect removes the unsent texts of these chats, also what the typing box saves as it leaves; ending a sign-in removes none", async () => {
  const kept = new Map<string, string>();
  const real = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); }, removeItem: (k: string) => { kept.delete(k); }, key: (i: number) => [...kept.keys()][i] ?? null, get length() { return kept.size; },
  } });
  try {
    const drafts = () => { kept.clear(); for (const k of ["tg:a", "tg:-100", "chat:1", "people:tg:1"]) saveDraft(k, "text", []); };
    const s = server({ a: [] });
    const { store, waits } = await opened(s);
    drafts();
    await store.unlink();
    saveDraft("tg:a", "last words", []); // the box as it leaves
    expect(waits.every((w) => w.ms < 1_000)).toBe(true);
    for (const w of waits.splice(0)) w.fn();
    expect([...kept.keys()]).toEqual(["cm.draft.chat:1", "cm.draft.people:tg:1"]);
    for (const state of [{ step: "scan", url: "tg://login", until: 1 }, { step: "trouble", why: "app", until: null, linked: false }] as ChatsState[]) {
      drafts();
      s.state = state;
      await store.changed();
      await store.unlink();
      expect([waits.length, kept.size]).toEqual([0, 4]);
    }
    s.state = { step: "trouble", why: "offline", until: null, linked: true };
    await store.changed();
    await store.unlink();
    expect(kept.size).toBe(2);
  } finally {
    if (real) Object.defineProperty(globalThis, "localStorage", real); else delete (globalThis as Record<string, unknown>).localStorage;
  }
});

test("a page that does not reach what is loaded replaces it; a message missing in the page is gone", () => {
  expect(mergeChatPage(range(1, 3), range(60, 109), true, false).messages.map((m) => m.seq)[0]).toBe(60);
  expect(mergeChatPage(range(1, 5), [msg(3), msg(5)], true, true).messages.map((m) => m.seq)).toEqual([1, 2, 3, 5]);
});
