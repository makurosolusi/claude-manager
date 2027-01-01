import { afterEach, beforeEach, expect, test } from "bun:test";
import { chatHeSees, SEEN_KEY, watchSeenChat } from "../src/web/lib/chat.seen.ts";
import { attachChat, resetAppConversation } from "../src/web/lib/conversation.app.ts";

// Which chat he looks at, also for a tab he does not look at (T-2760).

const g = globalThis as Record<string, unknown>;
const saved = { localStorage: g.localStorage, window: g.window, document: g.document };
const link = { send: async () => true, working: () => false };
let store: Map<string, string>;
let page: EventTarget & { visibilityState: string };
let ends: (() => void)[];
const watch = () => { const end = watchSeenChat(); ends.push(end); return end; };
const fire = (type: string) => (g.window as EventTarget).dispatchEvent(new Event(type));
const chat = () => store.get(SEEN_KEY)?.split(" ")[1];

beforeEach(() => {
  store = new Map();
  ends = [];
  g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  g.window = new EventTarget();
  g.document = page = Object.assign(new EventTarget(), { visibilityState: "visible" });
  resetAppConversation();
});
afterEach(() => {
  for (const end of ends) end();
  resetAppConversation();
  Object.assign(g, saved);
});

test("the tab he looks at writes its chat down, each time that changes", () => {
  watch();
  expect([chat(), chatHeSees()]).toEqual(["", null]);
  const leave = attachChat("m-1", link);
  expect([chat(), chatHeSees()]).toEqual(["m-1", "m-1"]);
  leave(); // another page of the app
  expect([chat(), chatHeSees()]).toEqual(["", null]);
  attachChat("m-1", link); // and back to the same chat
  expect(chat()).toBe("m-1");
});

test("another tab was looked at last: its chat counts here, and this tab's own changes do not", () => {
  watch();
  attachChat("m-1", link);
  store.set(SEEN_KEY, "tab-2 m-2");
  expect(chatHeSees()).toBe("m-2");
  attachChat("m-3", link);
  expect(chatHeSees()).toBe("m-2");
  store.set(SEEN_KEY, "tab-2 "); // that tab shows a page without a chat
  expect(chatHeSees()).toBeNull();
});

test("he comes back to this tab, or it opens in front: it counts again; a hidden one does not", () => {
  page.visibilityState = "hidden";
  store.set(SEEN_KEY, "tab-2 m-2");
  watch();
  attachChat("m-1", link);
  page.dispatchEvent(new Event("visibilitychange"));
  expect(chatHeSees()).toBe("m-2");
  page.visibilityState = "visible";
  page.dispatchEvent(new Event("visibilitychange"));
  expect(chatHeSees()).toBe("m-1");
  store.set(SEEN_KEY, "tab-2 m-2");
  fire("focus"); // two windows side by side are both visible
  expect(chatHeSees()).toBe("m-1");
});

test("a tab that closes takes its own line away, not that of another", () => {
  watch();
  attachChat("m-1", link);
  fire("pagehide");
  expect(store.has(SEEN_KEY)).toBe(false);
  expect(chatHeSees()).toBe("m-1");
  store.set(SEEN_KEY, "tab-2 m-2");
  fire("pagehide");
  expect(store.get(SEEN_KEY)).toBe("tab-2 m-2");
});

test("without storage this tab's own chat counts", () => {
  const no = () => { throw new Error("blocked"); };
  g.localStorage = { getItem: no, setItem: no, removeItem: no };
  watch();
  attachChat("m-1", link);
  expect(chatHeSees()).toBe("m-1");
});
