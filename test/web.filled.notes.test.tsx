// Pages that read for themselves (T-1774): what was filled is there on the first draw when he comes back, a failed read removes
// nothing, and private messages never reach the copy that outlives a reload.
import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { InboxThread } from "../src/web/components/inbox.thread.tsx";
import { NoteBody, NoteTitle } from "../src/web/components/notes.body.tsx";
import { resetStore } from "../src/web/lib/api.store.ts";
import { useTelegramHistory } from "../src/web/lib/telegram.history.client.ts";
import { useNotesList } from "../src/web/lib/notes.list.use.ts";
import { useOpenNote } from "../src/web/lib/notes.open.use.ts";
import { dropTab, readTab, TAB_KEY, writeTab } from "../src/web/lib/view.tab.ts";
import { installTinyDom, markupOf, tinyBox } from "./tiny.dom.helpers.ts";

const names = ["sessionStorage", "localStorage", "fetch", "WebSocket"] as const;
const real = names.map((n) => [n, Object.getOwnPropertyDescriptor(globalThis, n)] as const);
const put = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
const boxes = new Map<string, string>();

/** What every request is answered with now; a request it gives nothing for stays open. */
let answer: (url: string, init?: RequestInit) => Response | undefined;
const waiting: { url: string; resolve: (r: Response) => void }[] = [];
let restore = () => {};
let quiet: { mockRestore(): void }[] = [];
let root: Root | null = null;

beforeAll(() => {
  restore = installTinyDom();
  const storage = { getItem: (k: string) => boxes.get(k) ?? null, setItem: (k: string, v: string) => void boxes.set(k, v), removeItem: (k: string) => void boxes.delete(k) };
  put("sessionStorage", storage);
  put("localStorage", storage);
  put("WebSocket", class { readyState = 0; send() {} close() {} addEventListener() {} });
  put("fetch", (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const now = url.startsWith("/api/session") ? Response.json({ token: "test-token" }) : answer(url, init);
    return now ? Promise.resolve(now) : new Promise<Response>((resolve) => waiting.push({ url, resolve }));
  });
  quiet = [spyOn(console, "warn").mockImplementation(() => {}), spyOn(console, "debug").mockImplementation(() => {})];
});
beforeEach(() => { boxes.clear(); waiting.length = 0; answer = () => undefined; readTab({ viewer: "viewer-a", privacy: false }); });
afterEach(() => { close(); resetStore(); dropTab(); });
afterAll(async () => {
  await Bun.sleep(20);
  for (const q of quiet) q.mockRestore();
  for (const [n, d] of real) if (d) Object.defineProperty(globalThis, n, d); else delete (globalThis as Record<string, unknown>)[n];
  restore();
});

/** Draws `use` and gives what it returned on its latest draw; `first` is the very first one. */
function draw<T>(use: () => T): { first: T; now: () => T } {
  const seen: T[] = [];
  function Probe() { seen.push(use()); return null; }
  root = createRoot(tinyBox());
  flushSync(() => root!.render(<Probe />));
  return { first: seen[0]!, now: () => seen.at(-1)! };
}
let box: { textContent: string };
function show(Part: () => React.ReactNode) {
  const b = tinyBox();
  box = b as unknown as { textContent: string };
  root = createRoot(b);
  flushSync(() => root!.render(<Part />));
}
function close() { flushSync(() => root?.unmount()); root = null; }
const settle = () => Bun.sleep(20);
/** The tab's copy as a reload would write it. */
const tabCopy = () => { writeTab(); return boxes.get(TAB_KEY) ?? ""; };

const FILTER = { scope: "all", kind: null, tag: null, by: null, author: null, q: "" } as never;
const META = { id: "n1", project: "_global", title: "Shopping", tags: [], pinned: false };
const note = (body: string, etag: string) => ({ note: { ...META, path: "a.md", template: "none", created: "", updated: "", body, etag, spoken: [{ at: 1, text: "spoken words" }] }, etag });
const NO_REC = { detail: null, error: null, busy: false, refresh: () => {}, act: () => {}, fix: async () => {} };
const listed = (url: string) => (url.includes("/api/notes?") ? Response.json({ items: [META], total: 1, authors: [] }) : undefined);
const opened = (body: string, etag: string) => (url: string, init?: RequestInit) => (url.endsWith("/api/notes/n1") && (init?.method ?? "GET") === "GET" ? Response.json(note(body, etag)) : undefined);

test("the note list is there on the first draw, and a failed read keeps it", async () => {
  answer = listed;
  const a = draw(() => useNotesList(FILTER, false, 0));
  expect(a.first.loading).toBe(true);
  await settle();
  close();
  answer = () => Response.json({ error: "broken" }, { status: 500 });
  const b = draw(() => useNotesList(FILTER, false, 0));
  expect(b.first).toMatchObject({ loading: false, total: 1, items: [{ title: "Shopping" }] });
  await settle();
  expect(b.now().items).toHaveLength(1);
  expect(b.now().error).not.toBeNull();
});

test("an opened note is there on the first draw, without the spoken words", async () => {
  answer = opened("milk", "e1");
  const a = draw(() => useOpenNote("n1"));
  await settle();
  expect(a.now().body).toBe("milk");
  close();
  answer = () => undefined;
  const b = draw(() => useOpenNote("n1"));
  expect(b.first).toMatchObject({ body: "milk", title: "Shopping", loading: false });
  expect(b.first.note?.spoken).toBeUndefined();
});

test("a failed read of a held note leaves it on screen; a note that is gone does not stay", async () => {
  answer = opened("milk", "e1");
  draw(() => useOpenNote("n1"));
  await settle();
  close();
  answer = () => Response.json({ error: "broken" }, { status: 500 });
  const b = draw(() => useOpenNote("n1"));
  await settle();
  expect(b.now()).toMatchObject({ body: "milk", loadError: null });
  close();
  answer = () => Response.json({ error: "no such note" }, { status: 404 });
  const c = draw(() => useOpenNote("n1"));
  await settle();
  expect(c.now()).toMatchObject({ note: null, loadGone: true });
});

/** Leaves note n1 held with the text "milk" (version e1), and opens it again while its read is on the way. */
async function comeBack() {
  answer = opened("milk", "e1");
  draw(() => useOpenNote("n1"));
  await settle();
  close();
  answer = () => undefined;
  return draw(() => useOpenNote("n1"));
}
const land = (body: string, etag: string) => waiting.find((w) => w.url.endsWith("/api/notes/n1"))!.resolve(Response.json(note(body, etag)));

test("a held note takes no typing until its read landed, and saves on the version that was read right after it", async () => {
  const b = await comeBack();
  expect(b.first.unread).toBe(true);
  b.now().edit({ body: "milk and eggs", title: "Other", tags: ["x"], pinned: true });
  await settle();
  expect(b.now()).toMatchObject({ body: "milk", title: "Shopping", save: "saved", unread: true });
  const sent: (string | null)[] = [];
  answer = (_url, init) => { sent.push(new Headers(init?.headers).get("If-Match")); return Response.json(note("bread and eggs", "e3")); };
  land("bread", "e2");
  await settle();
  expect(b.now()).toMatchObject({ body: "bread", unread: false });
  b.now().edit({ body: "bread and eggs" });
  expect(await b.now().flush()).toBe(true);
  expect(sent).toEqual(["e2"]);
});

test("the editor is not loaded again when the read brings the same words", async () => {
  const b = await comeBack();
  await settle();
  const { rev } = b.now();
  land("milk", "e2");
  await settle();
  expect(b.now()).toMatchObject({ unread: false, rev });
});

test("leaving a held note before its read landed saves nothing and holds what was there", async () => {
  await comeBack();
  const asked: string[] = [];
  close();
  answer = (url, init) => { asked.push(init?.method ?? "GET"); return opened("bread", "e2")(url, init); };
  land("bread", "e2");
  await settle();
  expect(asked).toEqual([]);
  expect(draw(() => useOpenNote("n1")).first.body).toBe("milk");
});

test("words that could not be stored come back without loading the editor twice, also when he left before the read landed", async () => {
  answer = opened("milk", "e1");
  const a = draw(() => useOpenNote("n1"));
  await settle();
  answer = () => Response.json({ error: "broken" }, { status: 500 });
  a.now().edit({ body: "milk and eggs" });
  close();
  await settle();
  answer = () => undefined;
  draw(() => useOpenNote("n1"));
  close();
  land("milk", "e1");
  await settle();
  waiting.length = 0;
  const b = draw(() => useOpenNote("n1"));
  expect(b.first).toMatchObject({ body: "milk and eggs", unread: true });
  await settle();
  const { rev } = b.now();
  const sent: unknown[] = [];
  answer = (_url, init) => { sent.push(JSON.parse(String(init?.body))); return Response.json(note("milk and eggs", "e2")); };
  land("milk", "e1");
  await settle();
  expect(b.now()).toMatchObject({ body: "milk and eggs", unread: false, rev });
  expect(await b.now().flush()).toBe(true);
  expect(sent).toMatchObject([{ body: "milk and eggs" }]);
});

/** A host that has note n1 as `body` (version `etag`) and refuses a save on another version, as the real one does; `sent` gets every If-Match. */
function host(body: string, etag: string, sent: (string | null)[] = []) {
  let now = note(body, etag);
  return (url: string, init?: RequestInit) => {
    if (init?.method !== "PUT") return url.endsWith("/api/notes/n1") ? Response.json(now) : undefined;
    const on = new Headers(init.headers).get("If-Match");
    sent.push(on);
    if (on !== "*" && on !== now.etag) return Response.json({ error: "changed since it was read" }, { status: 409 });
    now = note(JSON.parse(String(init.body)).body, `${now.etag}+`);
    return Response.json(now);
  };
}
const broken = () => Response.json({ error: "broken" }, { status: 500 });
/** Opens note n1 ("milk", e1), types "milk and eggs" and leaves; `then` answers from the typing on. */
async function typeAndLeave(then: typeof answer, wait = false) {
  answer = opened("milk", "e1");
  const a = draw(() => useOpenNote("n1"));
  await settle();
  answer = then;
  a.now().edit({ body: "milk and eggs" });
  if (wait) { await a.now().flush(); await settle(); expect(a.now().save).toBe("conflict"); }
  close();
  await settle();
}

for (const wait of [true, false]) test(`leaving ${wait ? "during a conflict" : "with a save that then conflicts"}: his words are back with the choice, and nothing is written over`, async () => {
  const sent: (string | null)[] = [];
  answer = host("bread", "e2", sent);
  await typeAndLeave(answer, wait);
  const b = draw(() => useOpenNote("n1"));
  expect(b.first.body).toBe("milk and eggs");
  await settle();
  expect(b.now()).toMatchObject({ body: "milk and eggs", title: "Shopping", save: "conflict", unread: false });
  expect(sent).toEqual(["e1", "e1"]);
  await b.now().keepMine();
  await settle();
  expect(b.now()).toMatchObject({ body: "milk and eggs", save: "saved" });
  expect(sent).toEqual(["e1", "e1", "*"]);
});

test("back before the leaving save answered: the read waits for it, and its conflict shows on this opening", async () => {
  await typeAndLeave(opened("bread", "e2")); // the save stays open, a read would be answered
  const b = draw(() => useOpenNote("n1"));
  await settle();
  expect(b.now()).toMatchObject({ body: "milk and eggs", save: "saved", unread: true });
  answer = host("bread", "e2");
  waiting.find((w) => w.url.endsWith("/api/notes/n1"))!.resolve(Response.json({ error: "changed since it was read" }, { status: 409 }));
  await settle();
  expect(b.now()).toMatchObject({ body: "milk and eggs", save: "conflict", unread: false });
});

test("a save failed and the note changed elsewhere: his words are back with the choice; the latest can still be loaded", async () => {
  await typeAndLeave(broken);
  answer = host("bread", "e2");
  const b = draw(() => useOpenNote("n1"));
  await settle();
  expect(b.now()).toMatchObject({ body: "milk and eggs", save: "conflict" });
  await b.now().reload();
  await settle();
  expect(b.now()).toMatchObject({ body: "bread", save: "saved" });
  // From here his text stands on the version he loaded: a failed save alone is no conflict.
  answer = broken;
  b.now().edit({ body: "bread and jam" });
  close();
  await settle();
  const sent: (string | null)[] = [];
  answer = host("bread", "e2", sent);
  const c = draw(() => useOpenNote("n1"));
  await settle();
  expect(await c.now().flush()).toBe(true);
  expect([c.now().body, sent]).toEqual(["bread and jam", ["e2"]]);
});

test("kept words that are stored by now ask nothing and save nothing", async () => {
  await typeAndLeave(broken);
  const sent: (string | null)[] = [];
  answer = host("milk and eggs", "e2", sent);
  const b = draw(() => useOpenNote("n1"));
  await settle();
  expect(await b.now().flush()).toBe(true);
  expect(b.now()).toMatchObject({ body: "milk and eggs", save: "saved", unread: false });
  expect(sent).toEqual([]);
  b.now().edit({ body: "milk, eggs and jam" });
  expect(await b.now().flush()).toBe(true);
  expect(sent).toEqual(["e2"]);
});

test("with the host away a held note stays readable, says so, and cannot be changed", async () => {
  await comeBack();
  close();
  answer = () => { throw new TypeError("fetch failed"); };
  const b = draw(() => useOpenNote("n1"));
  await settle();
  expect(b.now()).toMatchObject({ body: "milk", loadError: null, unread: true, away: "Can't connect to the app. Trying again…" });
  const html = renderToStaticMarkup(<><NoteTitle open={b.now()} readOnly={false} /><NoteBody open={b.now()} note={b.now().note!} rec={NO_REC} privacy={false} onProblem={() => {}} /></>);
  expect(html).toContain("Can&#x27;t connect to the app. Trying again…</p>");
  expect(html).toMatch(/<textarea[^>]*readOnly=""/);
  expect(html).toMatch(/<fieldset disabled=""[^>]*>.*data-talk="idle"/);
});

test("a fresh answer replaces a held note he did not touch", async () => {
  answer = opened("milk", "e1");
  draw(() => useOpenNote("n1"));
  await settle();
  close();
  answer = opened("bread", "e2");
  const b = draw(() => useOpenNote("n1"));
  await settle();
  expect(b.now()).toMatchObject({ body: "bread", save: "saved" });
});

const THREAD = { thread: { id: "t1", title: "private title", paused: false, members: [] }, messages: [{ id: "m1", at: 1, mine: false, text: "private words", label: "Ana" }] };
const PEERS = { me: { deviceId: "me", name: "private computer", tag: "", projects: [], hidden: [] }, contacts: [], linking: [], invites: [] };
const inboxRoutes = (url: string) => {
  if (url.includes("/threads/t1")) return Response.json(THREAD);
  if (url.includes("/api/peers/threads")) return Response.json({ threads: [] });
  if (url.includes("/api/peers/review")) return Response.json({ items: [], settings: null });
  if (url.includes("/api/peers")) return Response.json(PEERS);
  if (url.includes("/api/telegram/messages")) return Response.json({ messages: [{ id: 1, at: "2026-12-26T10:00:00Z", from: "owner", text: "private telegram", buttons: [], status: "sent" }], queued: [], linked: true, bot: null, more: false });
  return undefined;
};

test("a conversation is there on the first draw when he comes back, and never in the copy that outlives a reload", async () => {
  answer = inboxRoutes;
  const open = () => <InboxThread id="t1" onChanged={() => {}} />;
  show(open);
  await settle();
  expect(box.textContent).toContain("private words");
  close();
  answer = () => Response.json({ error: "broken" }, { status: 500 });
  show(open);
  expect(box.textContent).toContain("private words");
  await settle();
  expect(box.textContent).toContain("private words");
  close();
  expect(tabCopy()).not.toContain("private");
});

test("a held request keeps its buttons in place, but they wait for the first read of this visit", async () => {
  const review = { id: "THEM:1", state: "waiting", ask: "fix the login page", expiresAt: Date.now() + 1e6 };
  const asks = { ...THREAD, messages: [{ ...THREAD.messages[0], who: { name: "Ana", animal: null, device: "Ana's", project: null }, review }] };
  const routes = (url: string) => (url.includes("/threads/t1") ? Response.json(asks) : inboxRoutes(url));
  const open = () => <InboxThread id="t1" onChanged={() => {}} />;
  const no = () => /<BUTTON[^<]*>Decline<\/>/.exec(markupOf(box as unknown as HTMLElement))![0];
  answer = routes;
  show(open);
  await settle();
  expect(no()).not.toContain("disabled=");
  close();
  answer = (url) => (url.includes("/threads/t1") ? routes(url) : undefined); // half of the read is still on its way
  show(open);
  expect(no()).toContain("disabled=");
  await settle();
  expect(no()).toContain("disabled=");
  for (const w of waiting.splice(0)) w.resolve(routes(w.url)!);
  await settle();
  expect(no()).not.toContain("disabled=");
});

test("Telegram messages stay between pages and over a stopped host, and are not in the tab's copy", async () => {
  answer = inboxRoutes;
  draw(() => useTelegramHistory(""));
  await settle();
  close();
  answer = () => Response.json({ hostDown: true });
  const b = draw(() => useTelegramHistory(""));
  expect(b.first.messages.map((m) => m.text)).toEqual(["private telegram"]);
  await settle();
  expect(b.now().page?.hostDown).toBe(true);
  expect(b.now().messages).toHaveLength(1);
  close();
  expect(tabCopy()).not.toContain("private telegram");
});

test("the notes names are not written to the tab's copy until view.tab.allow.ts lists them", async () => {
  answer = (url, init) => listed(url) ?? opened("milk", "e1")(url, init);
  draw(() => [useNotesList(FILTER, false, 0), useOpenNote("n1")]);
  await settle();
  expect(tabCopy()).not.toContain("spoken words");
});
