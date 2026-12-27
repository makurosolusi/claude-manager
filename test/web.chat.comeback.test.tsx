// Coming back to a running chat: what was on screen stays, an open card cannot be answered until the chat is read.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { Activity } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { ActiveChat } from "../src/web/components/workspace.active.tsx";
import { useChatPlace } from "../src/web/lib/chat.place.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { resetStore } from "../src/web/lib/api.store.ts";
import { resetSubtitles } from "../src/web/lib/subtitle.store.ts";
import { closeManagersSocket } from "../src/web/lib/use.managers.ts";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";

const ID = "m1";
const card = { id: "a1", managerId: ID, kind: "tool", status: "pending", tool: "Bash", input: { command: "ls" }, createdAt: new Date().toISOString() };
let server: { approvals: object[]; posts: string[]; gate: Promise<void> | null };
const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = new URL(String(input), "http://localhost");
  if (url.pathname === "/api/session") return Response.json({ token: "t", write: true });
  if ((init?.method ?? "GET") !== "GET") {
    server.posts.push(url.pathname);
    return Response.json({});
  }
  if (url.pathname === `/api/managers/${ID}`) {
    await server.gate;
    return Response.json({
      manager: { id: ID, pid: 1, status: "working", agent: "claude", cwd: "/work", restarts: [], transcriptPath: "/t", createdAt: "2026-12-01T00:00:00.000Z", mode: "chat", name: "Shop" },
      health: [], approvals: server.approvals, events: [{ type: "user", uuid: "u1", text: "turn 1" }], workers: [],
    });
  }
  if (/approvals|requests/.test(url.pathname)) return Response.json({ items: [], requests: [] });
  return Response.json({ error: "not in this test" }, { status: 500 });
}) as unknown as typeof fetch;

let socket: { onmessage: ((e: { data: string }) => void) | null };
const frame = (f: object) => socket.onmessage!({ data: JSON.stringify(f) });

const real = { fetch: globalThis.fetch, WebSocket: globalThis.WebSocket, location: Object.getOwnPropertyDescriptor(globalThis, "location"), storage: Object.getOwnPropertyDescriptor(globalThis, "localStorage") };
let restore = () => {};
let realObserver: typeof MutationObserver;
beforeAll(() => {
  restore = installTinyDom();
  realObserver = globalThis.MutationObserver;
  globalThis.MutationObserver = window.ResizeObserver as unknown as typeof MutationObserver;
  Object.defineProperty(Object.getPrototypeOf(tinyBox()), "children", { configurable: true, get(this: { childNodes: { nodeType: number }[] }) { return this.childNodes.filter((c) => c.nodeType === 1); } });
  globalThis.fetch = fakeFetch;
  globalThis.WebSocket = class { onopen = null; onmessage = null; onclose = null; readyState = 1; send() {} close() {} constructor() { socket = this; } } as unknown as typeof WebSocket;
  Object.defineProperty(globalThis, "location", { value: { protocol: "http:", host: "localhost", hash: "" }, configurable: true });
});
afterAll(async () => {
  await Bun.sleep(20);
  resetSession();
  globalThis.fetch = real.fetch;
  globalThis.WebSocket = real.WebSocket;
  globalThis.MutationObserver = realObserver;
  Reflect.deleteProperty(Object.getPrototypeOf(tinyBox()) as object, "children");
  if (real.location) Object.defineProperty(globalThis, "location", real.location);
  else delete (globalThis as { location?: unknown }).location;
  if (real.storage) Object.defineProperty(globalThis, "localStorage", real.storage);
  else delete (globalThis as { localStorage?: unknown }).localStorage;
  restore();
});

let root: Root;
let box: HTMLElement;
beforeEach(() => {
  closeManagersSocket();
  resetStore();
  resetSubtitles(); // a sentence a voice test left as "playing now" would put the subtitle bar, which this DOM cannot measure, in the chat
  server = { approvals: [card], posts: [], gate: null };
  box = tinyBox();
  root = createRoot(box);
});
afterEach(async () => {
  flushSync(() => root.unmount());
  closeManagersSocket();
  await Bun.sleep(5);
});

const settle = () => Bun.sleep(40);
const changes = { entries: [], byTurn: () => undefined, upsert: () => {} } as never;
const chat = (mode: "visible" | "hidden") => flushSync(() => root.render(
  <Activity mode={mode}><ActiveChat id={ID} root={undefined} divisions={[]} changes={changes} onOpenChanges={() => {}} /></Activity>,
));
const text = () => box.textContent ?? "";
const elements = () => markupOf(box).match(/<[a-z]+[ >]/g)?.length ?? 0;
const stop = () => markupOf(box).includes('aria-label="Stop"');
const answers = () => server.posts.filter((p) => p.includes("a1"));

/** A running chat with one open approval, hidden and shown again while the server has not answered yet. */
async function comeBack(): Promise<() => Promise<void>> {
  chat("visible");
  await settle();
  frame({ type: "ready" });
  frame({ type: "snapshot", managerId: ID, events: [{ type: "user", uuid: "u1", text: "turn 1" }] });
  await settle();
  chat("hidden");
  await settle();
  let release = () => {};
  server.gate = new Promise<void>((done) => { release = done; });
  chat("visible");
  await settle();
  return async () => {
    release();
    server.gate = null;
    await settle();
  };
}

describe("a chat on a phone", () => {
  test("what stands over the conversation and over the box gives way, so the box stays in place", async () => {
    chat("visible");
    await settle();
    frame({ type: "ready" });
    frame({ type: "snapshot", managerId: ID, events: [{ type: "user", uuid: "u1", text: "turn 1" }] });
    await settle();
    const markup = markupOf(box).replaceAll("&amp;", "&").replaceAll("&gt;", ">");
    const gives = "max-sm:min-h-0 max-sm:shrink-[999]! max-sm:overflow-y-auto";
    expect(markup.split(gives)).toHaveLength(3);
    expect(markup).toContain("flex-1 flex-col max-sm:min-h-16");
    const notes = markup.indexOf("data-composer-notes");
    expect(markup.indexOf("data-composer-stack")).toBeLessThan(notes);
    expect(notes).toBeLessThan(markup.indexOf('id="workspace-composer"'));
  });
});

describe("coming back to a running chat", () => {
  test("nothing leaves the screen before the read answers, and nothing can be answered", async () => {
    chat("visible");
    await settle();
    const before = elements();
    const inert = () => markupOf(box).split(" inert").length;
    const usual = inert();
    const read = await comeBack();
    expect(elements()).toBeGreaterThanOrEqual(before);
    expect(text()).toContain("ls");
    expect(stop()).toBe(true);
    expect(inert()).toBeGreaterThan(usual);
    expect(text()).not.toContain("Checking if this still needs you…");
    flushSync(() => press(box, "Allow"));
    await settle();
    expect(answers()).toEqual([]);
    await read();
    expect(elements()).toBeGreaterThanOrEqual(before);
    expect(inert()).toBe(usual);
    flushSync(() => press(box, "Allow"));
    await settle();
    expect(answers()).toHaveLength(1);
  });

  test("a slow read keeps the card with a line, and drops what reads as running", async () => {
    const read = await comeBack();
    await Bun.sleep(1100);
    expect(text()).toContain("Checking if this still needs you…");
    expect(text()).toContain("ls");
    expect(stop()).toBe(false);
    await read();
    expect(text()).not.toContain("Checking if this still needs you…");
    expect(stop()).toBe(true);
  });

  test("a card answered elsewhere takes its answered look when the read lands", async () => {
    const read = await comeBack();
    server.approvals = [];
    await read();
    expect(text()).toContain("No longer waiting");
  });
});

describe("the reader's place across hide and show", () => {
  for (const atBottom of [false, true]) {
    test(atBottom ? "following the end: the old place is not brought back" : "reading above: the old place is not brought back", async () => {
      const saved = JSON.stringify({ rows: [["u1", 0]], answer: null });
      let held = 0;
      Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => saved, setItem: () => {}, removeItem: () => {} } });
      const scroll = { atBottom, ref: { current: { clientHeight: 100, addEventListener() {}, removeEventListener() {} } as unknown as HTMLElement }, hold: () => { held++; } };
      // The saved row is in an older page, so the place is restored after that page is loaded.
      let loaded = false;
      const before = { get: document.getElementById, frame: globalThis.requestAnimationFrame };
      document.getElementById = () => (loaded ? ({} as HTMLElement) : null);
      globalThis.requestAnimationFrame = (run) => Number(setTimeout(run, 0));
      const Reader = () => {
        useChatPlace("m1", scroll, { ready: true, answer: null, unread: () => false, loadEarlier: async () => { loaded = true; return true; } });
        return null;
      };
      const show = (mode: "visible" | "hidden") => flushSync(() => root.render(<Activity mode={mode}><Reader /></Activity>));
      show("visible");
      await settle();
      const first = held;
      show("hidden");
      await settle();
      show("visible");
      await settle();
      document.getElementById = before.get;
      globalThis.requestAnimationFrame = before.frame;
      expect([first, held]).toEqual([1, 1]);
    });
  }
});
