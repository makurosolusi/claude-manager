import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { installTinyDom, press, tinyBox } from "./tiny.dom.helpers.ts";
import { MineDialog } from "../src/web/components/workspace.mine.tsx";
import { parseLocate } from "../src/web/lib/chat.locate.ts";
import type { MinePage } from "../src/web/lib/chat.search.client.ts";

// test-only: made-up pages of the owner's messages; the tiny page has no events, so React's own props are called.
type Answer = MinePage | "fail";
const row = (id: string, line: string) => ({ id, line, at: "2026-12-20T08:00:00.000Z" });
const page = (messages: MinePage["messages"], before: number | null = null): MinePage => ({ messages, before, state: "ready" });

const asked: URLSearchParams[] = [];
let answer: (q: URLSearchParams) => Answer | Promise<Answer> = () => page([]);
const replaced: string[] = [];
const realFetch = globalThis.fetch;
const realHistory = Object.getOwnPropertyDescriptor(globalThis, "history");
let restoreDom = () => {};
let root: Root | undefined;
let box: HTMLElement;

beforeAll(() => {
  restoreDom = installTinyDom();
  Object.assign(Object.getPrototypeOf(tinyBox()), { showModal() {}, close() {} });
  Object.defineProperty(globalThis, "history", { configurable: true, value: { state: null, replaceState: (_s: unknown, _t: string, url: string) => void replaced.push(url) } });
  globalThis.fetch = (async (url: string) => {
    if (url === "/api/session") return Response.json({ token: "t" });
    const q = new URL(url, "http://x").searchParams;
    asked.push(q);
    const got = await answer(q);
    return got === "fail" ? Response.json({ error: "boom" }, { status: 500 }) : Response.json(got);
  }) as never;
});
afterEach(async () => {
  flushSync(() => root?.unmount());
  root = undefined;
  asked.length = 0;
  replaced.length = 0;
  await Bun.sleep(20); // React's scheduler looks at `window` once after the last unmount
});
afterAll(() => {
  const proto = Object.getPrototypeOf(tinyBox()) as { showModal?: unknown; close?: unknown };
  delete proto.showModal;
  delete proto.close;
  globalThis.fetch = realFetch;
  if (realHistory) Object.defineProperty(globalThis, "history", realHistory);
  else delete (globalThis as { history?: unknown }).history;
  restoreDom();
});

const text = () => box.textContent ?? "";
/** Waits for the drawing to say so; the filter waits a moment before it asks. */
async function until(ok: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !ok(); i++) await Bun.sleep(5);
  expect(ok()).toBe(true);
}
let closed = 0;
function open(): void {
  box = tinyBox();
  root = createRoot(box);
  flushSync(() => root!.render(<MineDialog session="s1" onClose={() => closed++} />));
}
function type(value: string): void {
  const find = (n: any): ((e: object) => void) | undefined => {
    const props = Object.entries(n).find(([k]) => k.startsWith("__reactProps$"))?.[1] as { type?: string; onChange?: (e: object) => void } | undefined;
    if (props?.type === "search") return props.onChange;
    for (const c of n.childNodes) { const hit = find(c); if (hit) return hit; }
  };
  flushSync(() => find(box)!({ target: { value } }));
}
const rowText = (line: string): string => {
  const find = (n: any): string | undefined => {
    if (n.nodeName === "BUTTON" && n.textContent.endsWith(line)) return n.textContent;
    for (const c of n.childNodes) { const hit = find(c); if (hit) return hit; }
  };
  return find(box)!;
};

describe("Your messages", () => {
  test("lists them, and picking a row closes and asks for that message", async () => {
    answer = () => page([row("u2", "kedua"), row("u1", "pertama")]);
    open();
    await until(() => text().includes("pertama"));
    expect(text().indexOf("kedua")).toBeLessThan(text().indexOf("pertama"));
    expect(asked[0]!.get("session")).toBe("s1");
    closed = 0;
    press(box, rowText("pertama"));
    expect(closed).toBe(1);
    const locate = new URLSearchParams(replaced.at(-1)!.split("?")[1]).get("locate");
    expect(parseLocate(locate)).toEqual({ kind: "msg", id: "u1", words: "" });
  });

  test("says when there are none, and when none match", async () => {
    answer = () => page([]);
    open();
    await until(() => text().includes("No messages from you in this chat yet."));
    type("zebra");
    await until(() => text().includes("None of your messages match."));
    expect(asked.at(-1)!.get("q")).toBe("zebra");
  });

  test("a failed read says so, and Try again loads them", async () => {
    answer = () => "fail";
    open();
    await until(() => text().includes("Your messages did not load."));
    answer = () => page([row("u1", "pertama")]);
    press(box, "Try again");
    await until(() => text().includes("pertama"));
    expect(text()).not.toContain("did not load");
  });

  test("Show older adds the next page below", async () => {
    answer = (q) => (q.has("before") ? page([row("u1", "lama")]) : page([row("u2", "baru")], 42));
    open();
    await until(() => text().includes("Show older"));
    press(box, "Show older");
    await until(() => text().includes("lama"));
    expect(asked.at(-1)!.get("before")).toBe("42");
    expect(text().indexOf("baru")).toBeLessThan(text().indexOf("lama"));
    expect(text()).not.toContain("Show older");
  });

  test("a late answer to an older filter is dropped", async () => {
    let release = (_a: Answer) => {};
    answer = (q) => (q.get("q") === "satu" ? new Promise<Answer>((done) => { release = done; }) : page([row("u2", q.get("q") ? "cocok dua" : "semua")]));
    open();
    await until(() => text().includes("semua"));
    type("satu");
    await until(() => asked.some((q) => q.get("q") === "satu"));
    type("dua");
    await until(() => text().includes("cocok dua"));
    release(page([row("u1", "basi")]));
    await Bun.sleep(30);
    expect(text()).toContain("cocok dua");
    expect(text()).not.toContain("basi");
  });
});
