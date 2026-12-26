import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { AttachmentItem } from "../src/attachments/attachments.types.ts";
import { ChatAttachments } from "../src/web/components/chat.attachments.list.tsx";
import { resetStore } from "../src/web/lib/api.store.ts";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";

// T-1500: the pictures of the card turn pages, and Next reads older ones from the server.

const realFetch = globalThis.fetch;
let restore: () => void;
let root: Root | null = null;
beforeAll(() => { restore = installTinyDom(); });
afterAll(async () => { await Bun.sleep(20); restore(); });
afterEach(() => { flushSync(() => root?.unmount()); root = null; resetStore(); globalThis.fetch = realFetch; });

const item = (n: number): AttachmentItem => ({ key: "a".repeat(64), mime: "application/zip", size: 10, uuid: `u${n}`, idx: 0, kind: "user", by: "loopback", at: 0, name: `item-${String(n).padStart(2, "0")}.zip` }) as AttachmentItem;
const items = (from: number, n: number) => Array.from({ length: n }, (_, i) => item(from + i));
const settle = () => new Promise((r) => setTimeout(r, 20));

async function mount(pages: ({ items: AttachmentItem[]; next: string | null } | "fail")[]) {
  const asked: string[] = [];
  globalThis.fetch = (async (url: string) => {
    if (!url.startsWith("/api/attachments")) return Response.json({ token: "tok", write: false }); // test-only token
    asked.push(url);
    const page = pages.shift();
    if (!page || page === "fail") throw new TypeError("Failed to fetch");
    return Response.json(page);
  }) as unknown as typeof fetch;
  const box = tinyBox();
  root = createRoot(box);
  const noop = () => {};
  flushSync(() => root!.render(<ChatAttachments managerId="m1" refresh={0} prefs={{ view: "list", size: "medium", setView: noop, setSize: noop }} />));
  await settle();
  flushSync(() => {});
  const shown = () => [...new Set([...box.textContent!.matchAll(/item-(\d\d)/g)].map((m) => Number(m[1])))];
  const next = async () => { flushSync(() => press(box, "Next page")); await settle(); flushSync(() => {}); };
  return { box, asked, shown, next };
}

test("8 loaded: page 2 is read full before it shows, and Next skips no picture", async () => {
  const p = await mount([{ items: items(1, 8), next: "c1" }, { items: items(9, 7), next: null }]);
  await p.next();
  expect(p.shown()).toEqual([6, 7, 8, 9, 10]);
  await p.next();
  expect(p.shown()).toEqual([11, 12, 13, 14, 15]);
});

test("8 loaded, the read fails: the pictures there are show; the next try fills that page in place", async () => {
  const p = await mount([{ items: items(1, 8), next: "c1" }, "fail", { items: items(9, 7), next: null }]);
  await p.next();
  expect(p.shown()).toEqual([6, 7, 8]);
  await p.next();
  expect(p.shown()).toEqual([6, 7, 8, 9, 10]);
});

test("Previous while older ones are read: he is not pulled forward", async () => {
  const p = await mount([{ items: items(1, 10), next: "c1" }, { items: items(11, 5), next: null }]);
  await p.next();
  flushSync(() => press(p.box, "Next page"));
  flushSync(() => press(p.box, "Previous page"));
  await settle();
  flushSync(() => {});
  expect(p.shown()).toEqual([1, 2, 3, 4, 5]);
  expect(p.box.textContent).toContain("1–5 of 15");
});

/** A server that pages a chat's pictures by five; `hold` keeps the next answer matching it back until released. */
function server() {
  const chats: Record<string, number[]> = { m1: Array.from({ length: 12 }, (_, i) => i + 1), m2: [40, 41] };
  const asked: string[] = [];
  let held: { match: string; gate: Promise<void> } | null = null;
  const hold = (match: string) => {
    let release = () => {};
    held = { match, gate: new Promise<void>((r) => { release = r; }) };
    return release;
  };
  globalThis.fetch = (async (url: string) => {
    if (!url.startsWith("/api/attachments")) return Response.json({ token: "tok", write: false }); // test-only token
    const q = new URL(url, "http://x").searchParams;
    asked.push(`${q.get("manager")}:${q.get("before") ?? ""}`);
    // The answer is what the server held when asked.
    const before = Number(q.get("before") ?? 0);
    const rest = chats[q.get("manager")!]!.filter((n) => n > before);
    const body = { items: rest.slice(0, 5).map(item), next: rest.length > 5 ? String(rest[4]) : null };
    if (held && asked.at(-1) === held.match) { const { gate } = held; held = null; await gate; }
    return Response.json(body);
  }) as unknown as typeof fetch;
  return { chats, asked, hold };
}

async function open() {
  const box = tinyBox();
  root = createRoot(box);
  const noop = () => {};
  const prefs = { view: "list" as const, size: "medium" as const, setView: noop, setSize: noop };
  const done = async () => { await settle(); flushSync(() => {}); };
  const render = async (refresh: number, managerId = "m1") => { flushSync(() => root!.render(<ChatAttachments managerId={managerId} refresh={refresh} prefs={prefs} />)); await done(); };
  const shown = () => [...new Set([...box.textContent!.matchAll(/item-(\d\d)/g)].map((m) => Number(m[1])))];
  const next = async () => { flushSync(() => press(box, "Next page")); await done(); };
  await render(0);
  return { box, render, shown, next, done };
}

test("a refresh reads as many as were loaded and keeps his page; a deleted picture goes", async () => {
  const s = server();
  const p = await open();
  await p.next();
  await p.next();
  expect(p.shown()).toEqual([11, 12]);
  s.chats.m1 = s.chats.m1!.filter((n) => n !== 11);
  s.asked.length = 0;
  await p.render(1);
  expect(s.asked).toEqual(["m1:", "m1:5", "m1:10"]);
  expect(p.shown()).toEqual([12]);
  expect(p.box.textContent).toContain("11–11 of 11");
});

test("another manager starts anew", async () => {
  const s = server();
  const p = await open();
  await p.next();
  s.asked.length = 0;
  await p.render(0, "m2");
  expect(s.asked).toEqual(["m2:"]);
  expect(p.shown()).toEqual([40, 41]);
});

test("an overtaken refresh changes nothing", async () => {
  const s = server();
  const p = await open();
  const release = s.hold("m1:");
  await p.render(1);
  s.chats.m1 = [21, 22];
  await p.render(2);
  release();
  await p.done();
  expect(p.shown()).toEqual([21, 22]);
});

test("older ones read while a refresh runs are neither doubled nor dropped", async () => {
  const s = server();
  const p = await open();
  const release = s.hold("m1:");
  await p.render(1);
  await p.next();
  release();
  await p.done();
  expect(p.shown()).toEqual([6, 7, 8, 9, 10]);
  expect(p.box.textContent).toContain("6–10 of 10+");
  await p.next();
  expect(p.shown()).toEqual([11, 12]);
  expect(p.box.textContent).toContain("11–12 of 12");
});

test("12 pictures: five and the pager, Next shows others", async () => {
  const p = await mount([{ items: items(1, 12), next: null }]);
  expect(p.shown()).toEqual([1, 2, 3, 4, 5]);
  expect(p.box.textContent).toContain("1–5 of 12");
  await p.next();
  expect(p.shown()).toEqual([6, 7, 8, 9, 10]);
});

test("older ones on the server: of N+, a failed load stays put, a second click waits, then it moves on", async () => {
  const p = await mount([{ items: items(1, 5), next: "c1" }, "fail", { items: items(6, 3), next: null }]);
  expect(p.box.textContent).toContain("1–5 of 5+");
  await p.next();
  expect(p.shown()).toEqual([1, 2, 3, 4, 5]);
  expect(p.box.textContent).toContain("Could not list the images");
  flushSync(() => press(p.box, "Next page"));
  flushSync(() => press(p.box, "Next page"));
  await settle();
  flushSync(() => {});
  expect(p.asked).toHaveLength(3);
  expect(p.shown()).toEqual([6, 7, 8]);
  expect(p.box.textContent).toContain("6–8 of 8");
});
