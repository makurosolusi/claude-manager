import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { setCurrentLang } from "../src/lang/lang.ts";
import { SkipNotice } from "../src/web/components/skip.notice.tsx";
import { read, resetStore } from "../src/web/lib/api.store.ts";
import { resetSession } from "../src/web/lib/api.write.ts";
import { installTinyDom, markupOf, press, tinyBox } from "./tiny.dom.helpers.ts";

const realFetch = globalThis.fetch;
const realWarn = console.warn;
let restore = (): void => undefined;
let box: HTMLElement;
let root: Root;
let told: "fresh" | "moved" | undefined;
let write = true;
let readStatus = 200;
let putStatus = 200;
let seenStatus = 200;
let calls: string[] = [];
let bodies: unknown[] = [];

const answer = () => ({ presets: [], etag: "e1", notes: [], active: told ? "skip" : "auto", ...(told ? { told } : {}) });

beforeAll(() => { restore = installTinyDom(); });
afterAll(async () => { await Bun.sleep(20); restore(); });
beforeEach(() => {
  told = "fresh";
  write = true;
  readStatus = putStatus = seenStatus = 200;
  calls = [];
  bodies = [];
  console.warn = () => {};
  resetSession();
  resetStore();
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const path = String(url);
    const method = init?.method ?? "GET";
    if (path === "/api/session") return Response.json({ write, token: "t" }); // test-only token
    calls.push(`${method} ${path}`);
    if (method === "PUT") {
      bodies.push({ body: JSON.parse(String(init!.body)), etag: (init!.headers as Record<string, string>)["If-Match"] });
      if (putStatus !== 200) return Response.json({ error: "server words" }, { status: putStatus });
      told = undefined;
    }
    if (method === "POST") {
      if (seenStatus !== 200) return Response.json({ error: "server words" }, { status: seenStatus });
      told = undefined;
    }
    if (method === "GET" && readStatus !== 200) return Response.json({ error: "broken" }, { status: readStatus });
    return Response.json(answer());
  }) as unknown as typeof fetch;
  box = tinyBox();
  root = createRoot(box);
});
afterEach(() => {
  flushSync(() => root.unmount());
  resetStore();
  resetSession();
  setCurrentLang("en");
  globalThis.fetch = realFetch;
  console.warn = realWarn;
});

const settle = async () => { for (let i = 0; i < 5; i++) await Bun.sleep(2); };
const draw = async (tick = 0) => { flushSync(() => root.render(<SkipNotice tick={tick} />)); await settle(); };
// The toast is a portal into the shared region at the end of `<body>`, not into the box.
const page = () => document.body;
const text = () => page().textContent ?? "";
const click = async (label: string) => { flushSync(() => press(page(), label)); await settle(); };
const sent = (method: string) => calls.filter((c) => c.startsWith(method));

test("fresh and moved say what happened, with the button, the close and one link to Protection", async () => {
  await draw();
  for (const s of ["Agents work without asking", "Auto checks each step and asks now and then. You can change this any time in Protection.", "Use Auto instead"]) expect(text()).toContain(s);
  for (const s of ["Go back", "terminal"]) expect(text()).not.toContain(s);
  expect(markupOf(page())).toContain('aria-label="Dismiss notice"');
  expect(markupOf(page()).match(/href="#\/settings\/protection"/g)).toHaveLength(1);
  expect(markupOf(page())).toContain("max-sm:min-h-11");
  told = "moved";
  read("/api/policy/presets", { force: true });
  await settle();
  for (const s of ["Agents now work without asking", "Until now, Auto checked each step and asked now and then. You can change this any time in Protection.", "Go back to Auto"]) expect(text()).toContain(s);
  expect(markupOf(page()).match(/href="#\/settings\/protection"/g)).toHaveLength(1);
});

test("Indonesian, except the mode name", async () => {
  setCurrentLang("id");
  await draw();
  for (const s of ["Agent bekerja tanpa bertanya", "Auto memeriksa tiap langkah dan sesekali bertanya. Anda bisa mengubahnya kapan saja di Protection.", "Pakai Auto saja"]) expect(text()).toContain(s);
  expect(text()).not.toContain("terminal");
  told = "moved";
  read("/api/policy/presets", { force: true });
  await settle();
  for (const s of ["Sekarang agent bekerja tanpa bertanya", "Sebelumnya, Auto memeriksa tiap langkah dan sesekali bertanya. Anda bisa mengubahnya kapan saja di Protection.", "Kembali ke Auto"]) expect(text()).toContain(s);
  for (const s of ["Agents", "Proteksi", "Go back", "Use Auto"]) expect(text()).not.toContain(s);
});

test("nothing is drawn or sent when told is absent, the read failed, or the dashboard is read-only", async () => {
  for (const set of [() => { told = undefined; }, () => { readStatus = 404; }, () => { write = false; }]) {
    told = "fresh";
    write = true;
    readStatus = 200;
    calls = [];
    resetStore();
    resetSession();
    set();
    flushSync(() => root.unmount());
    root = createRoot(box);
    await draw();
    await draw(2 ** 32);
    expect(text()).toBe("");
    expect(calls.filter((c) => !c.startsWith("GET /api/policy/presets"))).toEqual([]);
    if (write) expect(calls).toHaveLength(1);
  }
});

test("Go back sends one Auto pick, even clicked twice, and the notice is gone", async () => {
  await draw();
  press(page(), "Use Auto instead");
  press(page(), "Use Auto instead");
  await settle();
  expect(sent("PUT")).toEqual(["PUT /api/policy/presets/auto/use"]);
  expect(bodies).toEqual([{ body: {}, etag: "e1" }]);
  expect(sent("POST")).toEqual([]);
  expect(calls).toContain("GET /api/policy");
  expect(text()).toBe("");
});

test("a refused or failed switch keeps the notice and says so in the page's language; the next click works", async () => {
  setCurrentLang("id");
  for (const status of [409, 500]) {
    putStatus = status;
    await draw();
    await click("Pakai Auto saja");
    expect(text()).toContain("Gagal pindah ke Auto. Coba lagi.");
    expect(text()).not.toContain("server words");
  }
  putStatus = 200;
  await click("Pakai Auto saja");
  expect(text()).toBe("");
});

test("X posts seen once and the notice stays away, also when saving that failed", async () => {
  for (const status of [200, 500]) {
    seenStatus = status;
    told = "fresh";
    calls = [];
    resetStore();
    flushSync(() => root.unmount());
    root = createRoot(box);
    await draw();
    await click("Dismiss notice");
    await draw(2 ** 32);
    expect(sent("POST")).toEqual(["POST /api/policy/presets/seen"]);
    expect(sent("PUT")).toEqual([]);
    expect(text()).toBe("");
  }
});

test("a preset picked elsewhere takes the notice away without a reload", async () => {
  await draw();
  told = undefined;
  read("/api/policy/presets", { force: true }); // what the Protection page's refetch does
  await settle();
  expect(text()).toBe("");
});

test("a mode changed outside the page is noticed at the next data tick", async () => {
  await draw();
  await draw(); // the tick is followed from the second render on
  told = undefined;
  await draw(2 ** 32 + 1);
  expect(text()).toBe("");
});
