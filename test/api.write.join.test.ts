import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { peek, read, seed, subscribe } from "../src/web/lib/api.store.ts";
import { loadSession, sendJson, WRITE_WAIT_MS } from "../src/web/lib/api.write.ts";
import { call } from "../src/web/lib/managers.client.ts";

const realFetch = globalThis.fetch;
let asked: string[] = [];
let answer: (url: string) => Response | Promise<Response>;
let offs: (() => void)[] = [];
const settle = () => Bun.sleep(5);
const session = () => Response.json({ token: "t", write: true });
const count = (url: string) => asked.filter((u) => u === url).length;

beforeEach(() => {
  asked = [];
  answer = (url) => (url === "/api/session" ? session() : Response.json({}));
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    asked.push(String(input));
    return answer(String(input));
  }) as typeof fetch;
});
afterEach(() => {
  for (const off of offs) off();
  offs = [];
  globalThis.fetch = realFetch;
  jest.useRealTimers();
});

const restore = () => {
  offs.push(subscribe("/api/a", () => {}));
  seed([{ url: "/api/a", path: "/api/a", data: 1 }]);
};

test("five callers at once are one session request; a later one asks again", async () => {
  await Promise.all(Array.from({ length: 5 }, loadSession));
  expect(count("/api/session")).toBe(1);
  await loadSession();
  expect(count("/api/session")).toBe(2);
});

test("a token 403 still retries once", async () => {
  answer = (url) => (url === "/api/session" ? session() : Response.json({ error: "invalid token" }, { status: 403 }));
  await expect(sendJson("POST", "/api/w", {}, "e")).rejects.toThrow("invalid token");
  expect(count("/api/w")).toBe(2);
  expect(count("/api/session")).toBe(2);
});

test("with nothing restored a write sets no timer", async () => {
  await loadSession();
  jest.useFakeTimers();
  await sendJson("POST", "/api/w", {}, "e");
  expect(jest.getTimerCount()).toBe(0);
  expect(count("/api/w")).toBe(1);
});

test("a write waits for a restored entry to be read", async () => {
  restore();
  const sent = call("POST", "/api/w", {});
  await settle();
  expect(asked).toEqual([]);
  read("/api/a", { force: false });
  await sent;
  expect(asked.indexOf("/api/a")).toBeLessThan(asked.indexOf("/api/w"));
});

test("a write goes out after the wait when the entry is never read", async () => {
  restore();
  jest.useFakeTimers();
  const sent = sendJson("POST", "/api/w", {}, "e");
  jest.advanceTimersByTime(WRITE_WAIT_MS - 1);
  expect(asked).toEqual([]);
  jest.advanceTimersByTime(1);
  await sent;
  expect(count("/api/w")).toBe(1);
});

test("a page that is or goes into the background does not wait", async () => {
  const listeners = new Map<string, () => void>();
  const page = { visibilityState: "visible", addEventListener: (type: string, cb: () => void) => void listeners.set(type, cb), removeEventListener: (type: string) => void listeners.delete(type) };
  const had = globalThis.document;
  globalThis.document = page as unknown as Document;
  try {
    restore();
    const sent = sendJson("POST", "/api/w", {}, "e");
    await settle();
    expect(asked).toEqual([]);
    page.visibilityState = "hidden";
    listeners.get("visibilitychange")!();
    await sent;
    await sendJson("POST", "/api/w", {}, "e");
    expect(count("/api/w")).toBe(2);
    expect(peek("/api/a")?.restored).toBe(true);
  } finally {
    globalThis.document = had;
  }
});

test("a success, a 5xx and a lost answer make held data be read again; a refusal does not", async () => {
  const off = subscribe("/api/held", () => {});
  read("/api/held", { force: false });
  await settle();
  off();
  const reread = async (write: () => Promise<unknown>) => {
    const before = count("/api/held");
    await write().catch(() => {});
    const keep = subscribe("/api/held", () => {});
    read("/api/held", { force: false });
    await settle();
    keep();
    return count("/api/held") > before;
  };
  const respond = (status: number) => (answer = (url) => (url === "/api/session" ? session() : Response.json({}, { status: url === "/api/w" ? status : 200 })));
  for (const write of [() => sendJson("POST", "/api/w", {}, "e"), () => call("POST", "/api/w", {})]) {
    respond(400);
    expect(await reread(write)).toBe(false);
    respond(200);
    expect(await reread(write)).toBe(true);
    respond(500);
    expect(await reread(write)).toBe(true);
    answer = (url) => (url === "/api/w" ? Promise.reject(new Error("gone")) : url === "/api/session" ? session() : Response.json({}));
    expect(await reread(write)).toBe(true);
  }
});
