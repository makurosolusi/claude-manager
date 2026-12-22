import { expect, test } from "bun:test";
import { PAGE_DEFAULT, type ChatSummary, type MessageView, type SendBody } from "../src/people/people.types.ts";
import { FilesError } from "../src/web/lib/workspace.files.ts";
import { FAST_MS, mergePage, PeopleStore, SLOW_MS } from "../src/web/lib/people.store.ts";
import { peopleChatChanged } from "../src/web/lib/people.use.ts";
import type { PeopleApi } from "../src/web/lib/people.client.ts";

// The one store behind every place that shows the chats, against a small server made of an array.

const chat = (o: Partial<ChatSummary> = {}): ChatSummary => ({ device: "d1", name: "Nabila", nickname: null, link: "linked", ready: "ready", caps: ["text", "file"], online: true, lastSeen: null, muted: false, keep: 0, unread: 0, last: null, ...o });
const msg = (seq: number, o: Partial<MessageView> = {}): MessageView => ({ id: `m${seq}`, mine: false, seq, at: seq * 1000, kind: "msg", text: `text ${seq}`, quote: null, file: null, state: null, ...o });
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => msg(a + i));

function server(messages: MessageView[] = [], firstUnread: number | null = null) {
  const s = { messages, firstUnread, calls: [] as string[], bodies: [] as SendBody[], offline: false, sendFails: false, uploads: [] as string[], afterOpen: async () => {} };
  const say = (what: string) => { s.calls.push(what); if (s.offline) throw new FilesError("GET", "/", 0, "The dashboard did not answer", "network"); };
  const unread = () => (s.firstUnread === null ? 0 : s.messages.filter((m) => !m.mine && m.seq >= s.firstUnread!).length);
  const api: PeopleApi = {
    async list() { say("list"); const n = unread(); return { chats: [chat({ unread: n })], unread: n, settings: { receipts: true } }; },
    async open(device, { before = Infinity, limit = PAGE_DEFAULT } = {}) {
      say(`open ${device}${before === Infinity ? "" : ` before ${before}`}`);
      const all = s.messages.filter((m) => m.seq < before);
      const answer = { chat: chat({ device, unread: unread() }), messages: all.slice(-limit).map((m) => ({ ...m })), more: all.length > limit, firstUnread: s.firstUnread };
      await s.afterOpen();
      return answer;
    },
    async send(_d, body) {
      say("send"); s.bodies.push(body);
      if (s.sendFails) throw new FilesError("POST", "/", 500, "The disk is full");
      const message = msg((s.messages.at(-1)?.seq ?? 0) + 1, { mine: true, text: "retry" in body ? "again" : body.text, state: "waiting" });
      s.messages.push(message);
      return { message };
    },
    async read(_d, upTo) { say(`read ${upTo}`); s.firstUnread = null; return { unread: 0 }; },
    async patch(_d, p) { say(`patch ${JSON.stringify(p)}`); return { chat: chat(p) }; },
    async settings(p) { say("settings"); return { settings: { receipts: true, ...p } }; },
    async removeChat() { say("removeChat"); s.messages = []; return { ok: true, both: false }; },
    async removeMessage(_d, id, mine, both) { say(`remove ${id} ${mine} ${both}`); s.messages = s.messages.filter((m) => m.id !== id); return { ok: true, both }; },
    async upload(f, name, progress) { say("upload"); s.uploads.push(name); progress(0.5); return { file: { id: `f-${name}`, name, size: f.size, state: "staged", moved: 0, picture: false, program: false, thumb: null, pause: null } }; },
    async file() { return new Blob(["x"]); },
  };
  return Object.assign(s, { api });
}
function polled() {
  const p = { started: 0, stopped: 0, ms: 0, tick: () => {} };
  const poll = ((fn: () => void, ms: number) => { p.started++; p.ms = ms; p.tick = fn; return () => { p.stopped++; }; }) as never;
  return Object.assign(p, { poll });
}
const settle = async () => { for (let i = 0; i < 40; i++) await Promise.resolve(); await Bun.sleep(0); for (let i = 0; i < 40; i++) await Promise.resolve(); };
const texts = (s: PeopleStore, d = "d1") => s.snapshot().threads.get(d)!.messages.map((m) => m.text);

test("a floating panel and the Inbox at once: one poll, one request per round, and it ends with the last of them", async () => {
  const srv = server(range(1, 3));
  const p = polled();
  const store = new PeopleStore(srv.api, p.poll);
  const a = store.watch("d1");
  const b = store.watch("d1");
  await settle();
  srv.calls.length = 0;
  p.tick();
  await settle();
  expect(srv.calls).toEqual(["list", "open d1"]);
  expect(p.started - p.stopped).toBe(1);
  expect(p.ms).toBe(SLOW_MS);
  a();
  expect(p.started - p.stopped).toBe(1);
  b();
  expect(p.started - p.stopped).toBe(0);
});

test("an event asks again; many events during one answer become one more round; nobody watching asks nothing", async () => {
  const srv = server();
  const store = new PeopleStore(srv.api, polled().poll);
  peopleChatChanged(undefined, store);
  await settle();
  expect(srv.calls).toEqual([]);
  const stop = store.watch(null);
  await settle();
  srv.calls.length = 0;
  for (let i = 0; i < 5; i++) peopleChatChanged({ type: "peopleChat", sound: true, port: 1, at: 1 }, store);
  await settle();
  expect(srv.calls).toEqual(["list", "list"]);
  stop();
});

test("a page asked for before the owner wrote never takes the sent message away again, not even for a moment", async () => {
  const srv = server(range(1, 2));
  const store = new PeopleStore(srv.api, polled().poll);
  store.watch("d1");
  await settle();
  let release = () => {};
  srv.afterOpen = () => new Promise<void>((r) => { release = r; });
  void store.changed();
  await settle(); // the old page is made, its answer still on the way
  srv.afterOpen = async () => {};
  store.send("d1", [{ text: "hello" }]);
  await settle();
  const seen: boolean[] = [];
  store.subscribe(() => seen.push(texts(store).includes("hello")));
  release();
  await settle();
  expect(seen.length).toBeGreaterThan(0);
  expect(seen).not.toContain(false);
});

test("reading clears the count, and each place in the chat is told once", async () => {
  const srv = server(range(1, 3), 2);
  const store = new PeopleStore(srv.api, polled().poll);
  store.watch("d1");
  await settle();
  expect(store.snapshot().unread).toBe(2);
  await store.read("d1", 3);
  await store.read("d1", 3);
  expect(store.snapshot().unread).toBe(0);
  expect(srv.calls.filter((c) => c.startsWith("read"))).toEqual(["read 3"]);
});

test("opening loads back to the first unread message, however far it is", async () => {
  const srv = server(range(1, 200), 60);
  const store = new PeopleStore(srv.api, polled().poll);
  store.watch("d1");
  await settle();
  const t = store.snapshot().threads.get("d1")!;
  expect(t.loaded).toBe(true);
  expect(t.messages[0]!.seq).toBeLessThanOrEqual(60);
  expect(t.messages.at(-1)!.seq).toBe(200);
  expect(await store.reach("d1", (m) => m.id === "m1")).toBe(true);
  expect(await store.reach("d1", (m) => m.id === "gone")).toBe(false);
  expect(texts(store)).toHaveLength(200);
});

test("mergePage: a deleted message goes, older ones stay, unchanged ones keep their object, a gap keeps only the page", () => {
  const prev = range(1, 6);
  const page = [msg(4), msg(6, { text: "changed" }), msg(7)];
  const r = mergePage(prev, page, true, false);
  expect(r.messages.map((m) => m.seq)).toEqual([1, 2, 3, 4, 6, 7]);
  expect(r.messages[3]).toBe(prev[3]!);
  expect(r.messages[4]!.text).toBe("changed");
  expect(r.more).toBe(false);
  expect(mergePage(prev, range(1, 6), false, false).messages).toBe(prev);
  expect(mergePage(prev, range(50, 60), true, false)).toMatchObject({ more: true });
  expect(mergePage(prev, range(50, 60), true, false).messages).toHaveLength(11);
});

test("sending: shown at once with a clock, in order, then the server's message; a failed one stays and goes again", async () => {
  const srv = server(range(1, 1));
  const store = new PeopleStore(srv.api, polled().poll);
  store.watch("d1");
  await settle();
  store.send("d1", [{ text: "one", re: msg(1) }, { text: "two" }]);
  const waiting = store.snapshot().threads.get("d1")!.messages.slice(1);
  expect(waiting.map((m) => [m.text, m.state, m.local !== undefined])).toEqual([["one", "waiting", true], ["two", "waiting", true]]);
  expect(waiting[0]!.quote).toMatchObject({ id: "m1", mine: false, text: "text 1" });
  await settle();
  expect(texts(store)).toEqual(["text 1", "one", "two"]);
  expect(srv.bodies[0]).toEqual({ text: "one", re: { id: "m1", mine: false }, key: expect.any(String) } as never);
  expect(store.snapshot().threads.get("d1")!.messages.every((m) => !m.local)).toBe(true);

  srv.sendFails = true;
  store.send("d1", [{ text: "three" }]);
  await settle();
  const failed = store.snapshot().threads.get("d1")!.messages.at(-1)!;
  expect(failed).toMatchObject({ text: "three", state: "failed", local: { error: "The disk is full" } });
  srv.sendFails = false;
  await store.retry("d1", failed);
  await settle();
  expect(texts(store)).toEqual(["text 1", "one", "two", "three"]);
  // The same key again, so the server knows a message it already took; every message has its own.
  const keys = srv.bodies.map((b) => (b as { key?: string }).key!);
  expect(keys[3]).toBe(keys[2]!);
  expect(new Set(keys).size).toBe(3);
  expect(keys.every((k) => /^[0-9a-f]{32}$/.test(k))).toBe(true);
  await store.retry("d1", msg(9, { mine: true, state: "failed" }));
  expect(srv.bodies.at(-1)).toEqual({ retry: "m9" });
});

test("several files go one after another, each with its caption; a retry does not upload twice", async () => {
  const srv = server();
  const store = new PeopleStore(srv.api, polled().poll);
  store.watch("d1");
  await settle();
  const file = (name: string) => ({ file: new File(["abc"], name), thumb: name === "a.jpg" ? "AAA" : null, picture: name === "a.jpg", url: null });
  store.send("d1", [{ text: "look", file: file("a.jpg") }, { text: "", file: file("b.pdf") }]);
  expect(store.snapshot().threads.get("d1")!.messages.map((m) => m.file?.name)).toEqual(["a.jpg", "b.pdf"]);
  await settle();
  expect(srv.uploads).toEqual(["a.jpg", "b.pdf"]);
  expect(srv.bodies).toMatchObject([{ text: "look", file: "f-a.jpg", thumb: "AAA" }, { text: "", file: "f-b.pdf" }]);
  srv.sendFails = true;
  store.send("d1", [{ text: "", file: file("c.zip") }]);
  await settle();
  srv.sendFails = false;
  await store.retry("d1", store.snapshot().threads.get("d1")!.messages.at(-1)!);
  await settle();
  expect(srv.uploads).toEqual(["a.jpg", "b.pdf", "c.zip"]);
});

test("no answer from the own dashboard: said, what is loaded stays, and it asks again soon", async () => {
  const srv = server(range(1, 2));
  const p = polled();
  const store = new PeopleStore(srv.api, p.poll);
  store.watch("d1");
  await settle();
  srv.offline = true;
  await store.changed();
  expect(store.snapshot().trouble).toEqual({ kind: "offline" });
  expect(texts(store)).toHaveLength(2);
  expect(p.ms).toBe(FAST_MS);
  srv.offline = false;
  p.tick();
  await settle();
  expect(store.snapshot().trouble).toBeNull();
  expect(p.ms).toBe(SLOW_MS);
});

test("privacy mode empties the page: no names, no messages, no count", async () => {
  const srv = server(range(1, 2), 1);
  const store = new PeopleStore(srv.api, polled().poll);
  store.watch(null);
  await settle();
  srv.api.list = async () => { throw new FilesError("GET", "/", 403, "Chat is hidden in privacy mode.", "privacy"); };
  await store.changed();
  expect(store.snapshot()).toMatchObject({ trouble: { kind: "privacy" }, chats: null, unread: 0 });
  expect(store.snapshot().threads.size).toBe(0);
});

test("delete here and delete for both are told apart; one that was never sent just goes", async () => {
  const srv = server([msg(1, { mine: true }), msg(2)]);
  const store = new PeopleStore(srv.api, polled().poll);
  store.watch("d1");
  await settle();
  await store.remove("d1", store.snapshot().threads.get("d1")!.messages[0]!, true);
  await store.remove("d1", store.snapshot().threads.get("d1")!.messages[0]!, false);
  expect(srv.calls.filter((c) => c.startsWith("remove"))).toEqual(["remove m1 true true", "remove m2 false false"]);
  expect(texts(store)).toEqual([]);
  srv.sendFails = true;
  store.send("d1", [{ text: "x" }]);
  await settle();
  await store.remove("d1", store.snapshot().threads.get("d1")!.messages[0]!, false);
  expect(texts(store)).toEqual([]);
  expect(srv.calls.filter((c) => c.startsWith("remove"))).toHaveLength(2);
});
