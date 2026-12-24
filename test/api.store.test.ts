import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createElement, StrictMode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { useDraft } from "../src/web/components/speech.role.tsx";
import { useApi, useApiMany } from "../src/web/lib/api.client.ts";
import { MAX_ENTRIES, noteWrite, peek, read, resetStore, seed, subscribe, whenFresh } from "../src/web/lib/api.store.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

interface Asked { url: string; signal: AbortSignal; answer(body: unknown, status?: number): Promise<void> }

const realFetch = globalThis.fetch;
let asked: Asked[] = [];
const settle = () => Bun.sleep(5);

beforeEach(() => {
  asked = [];
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      const signal = init!.signal!;
      signal.addEventListener("abort", () => reject(signal.reason));
      asked.push({ url: String(input), signal, answer: async (body, status = 200) => { resolve(Response.json(body, { status })); await settle(); } });
    })) as typeof fetch;
});
afterEach(() => { resetStore(); globalThis.fetch = realFetch; });

describe("in components", () => {
  let restore = (): void => undefined;
  let roots: Root[] = [];
  beforeAll(() => { restore = installTinyDom(); });
  afterAll(async () => { await settle(); restore(); });
  afterEach(() => { for (const r of roots) flushSync(() => r.unmount()); roots = []; });

  const box = () => {
    const el = tinyBox();
    const root = createRoot(el);
    roots.push(root);
    return { el, root };
  };
  function Show({ path, tick = 0, project }: { path: string; tick?: number; project?: string }) {
    const s = useApi<{ v: string }>(path, { project }, tick);
    return createElement("i", null, `${s.data?.v ?? (s.loading ? "..." : "")}${s.stale ? " stale" : ""}${s.error ? ` !${s.error.message}` : ""};`);
  }
  const show = (props: Parameters<typeof Show>[0]) => createElement(Show, props);

  test("two readers are one request, also when React mounts twice", async () => {
    const a = box();
    flushSync(() => a.root.render(createElement(StrictMode, null, show({ path: "/api/a" }), show({ path: "/api/a" }))));
    await settle();
    expect(asked).toHaveLength(1);
    await asked[0]!.answer({ v: "one" });
    expect(a.el.textContent).toBe("one;one;");
  });

  test("going back shows the data in the first render; another project never shows it", async () => {
    const a = box();
    flushSync(() => a.root.render(show({ path: "/api/a", project: "x" })));
    await settle();
    await asked[0]!.answer({ v: "of x" });
    flushSync(() => a.root.render(show({ path: "/api/b" })));
    expect(a.el.textContent).toBe("...;");
    flushSync(() => a.root.render(show({ path: "/api/a", project: "x" })));
    expect(a.el.textContent).toBe("of x;");
    const other = box();
    flushSync(() => other.root.render(show({ path: "/api/a", project: "y" })));
    expect(other.el.textContent).toBe("...;");
  });

  test("a new query keeps the old data dimmed; an error after good data keeps the data", async () => {
    const a = box();
    flushSync(() => a.root.render(show({ path: "/api/a", project: "x" })));
    await settle();
    await asked[0]!.answer({ v: "of x" });
    flushSync(() => a.root.render(show({ path: "/api/a", project: "y" })));
    expect(a.el.textContent).toBe("of x stale;");
    await settle();
    await asked[1]!.answer({ v: "of y" });
    flushSync(() => a.root.render(show({ path: "/api/a", project: "y", tick: 1 })));
    await settle();
    await asked[2]!.answer({ error: "down" }, 500);
    expect(a.el.textContent).toBe("of y !GET /api/a failed (500): down;");
  });

  test("one tick on many readers is one request", async () => {
    const a = box();
    const draw = (tick: number) => flushSync(() => a.root.render(createElement("div", null, show({ path: "/api/a", tick }), show({ path: "/api/a", tick }))));
    draw(0);
    await settle();
    draw(1);
    await settle();
    expect(asked).toHaveLength(2);
    expect(asked[0]!.signal.aborted).toBe(true);
  });

  test("unmounting during a read aborts it without a warning", async () => {
    const seen: unknown[] = [];
    const real = console.error;
    console.error = (...args: unknown[]) => void seen.push(args);
    try {
      const a = box();
      flushSync(() => a.root.render(show({ path: "/api/a" })));
      await settle();
      flushSync(() => a.root.render(null));
      await settle();
      expect(asked[0]!.signal.aborted).toBe(true);
      expect(seen).toEqual([]);
    } finally { console.error = real; }
  });

  test("approvals and the like start empty on the next visit, other data does not", async () => {
    const a = box();
    const both = () => createElement("div", null, show({ path: "/api/approvals" }), show({ path: "/api/approvals-like" }));
    flushSync(() => a.root.render(both()));
    await settle();
    for (const q of asked) await q.answer({ v: "old" });
    flushSync(() => a.root.render(null));
    await settle();
    flushSync(() => a.root.render(both()));
    expect(a.el.textContent).toBe("...;old;");
  });

  test("an untouched draft follows the saved value, a changed one stays", () => {
    let type = (_: string) => {};
    function Field({ saved }: { saved: string }) {
      const [value, set] = useDraft(saved);
      type = set;
      return createElement("i", null, value);
    }
    const a = box();
    const draw = (saved: string) => flushSync(() => a.root.render(createElement(Field, { saved })));
    draw("old");
    draw("fresh");
    expect(a.el.textContent).toBe("fresh");
    flushSync(() => type("mine"));
    draw("newer");
    expect(a.el.textContent).toBe("mine");
  });

  test("many URLs: held ones show at once, a failed one is an Error", async () => {
    function Many({ urls }: { urls: string[] }) {
      const r = useApiMany<{ v: string }>(urls);
      return createElement("i", null, urls.map((u) => (r[u] instanceof Error ? "err" : ((r[u] as { v: string } | undefined)?.v ?? "..."))).join(" "));
    }
    const a = box();
    flushSync(() => a.root.render(createElement(Many, { urls: ["/api/a"] })));
    await settle();
    await asked[0]!.answer({ v: "a" });
    flushSync(() => a.root.render(createElement(Many, { urls: ["/api/a", "/api/b"] })));
    expect(a.el.textContent).toBe("a ...");
    await settle();
    expect(asked.map((q) => q.url)).toEqual(["/api/a", "/api/b"]);
    await asked[1]!.answer({}, 500);
    expect(a.el.textContent).toBe("a err");
  });
});

describe("the store", () => {
  let offs: (() => void)[] = [];
  const listen = (key: string, cb = () => {}) => {
    const off = subscribe(key, cb);
    offs.push(off);
    return off;
  };
  afterEach(() => { for (const off of offs) off(); offs = []; });

  test("a reset empties what is on screen, tells its readers and keeps them connected", async () => {
    let told = 0;
    listen("/api/a", () => void told++);
    read("/api/a", { force: false });
    await asked[0]!.answer(1);
    read("/api/a", { force: true });
    resetStore();
    expect(told).toBe(2);
    expect(peek("/api/a")).toBeUndefined();
    expect(asked[1]!.signal.aborted).toBe(true);
    read("/api/a", { force: false });
    await asked[2]!.answer(2);
    expect(told).toBe(3);
    expect(peek("/api/a")?.data).toBe(2);
  });

  test("an older answer never replaces a newer one, and a write ends joining", async () => {
    listen("/api/a");
    read("/api/a", { force: false });
    read("/api/a", { force: false });
    expect(asked).toHaveLength(1);
    noteWrite();
    read("/api/a", { force: false });
    expect(asked).toHaveLength(2);
    await asked[1]!.answer({ v: "new" });
    await asked[0]!.answer({ v: "old" });
    expect(peek("/api/a")?.data).toEqual({ v: "new" });
  });

  test("young data is not read again unless forced or written over while off screen", async () => {
    const off = listen("/api/a");
    read("/api/a", { force: false });
    await asked[0]!.answer({ v: 1 });
    read("/api/a", { force: false });
    expect(asked).toHaveLength(1);
    off();
    noteWrite();
    read("/api/a", { force: false });
    expect(asked).toHaveLength(2);
  });

  test("the least recently used entry off screen is evicted; one on screen stays", async () => {
    listen("/api/shown");
    seed([{ url: "/api/shown", path: "/api/shown", data: 0 }]);
    seed(Array.from({ length: MAX_ENTRIES + 5 }, (_, i) => ({ url: `/api/n?i=${i}`, path: "/api/n", data: i })));
    expect(peek("/api/shown")?.data).toBe(0);
    expect(peek("/api/n?i=0")).toBeUndefined();
    expect(peek(`/api/n?i=${MAX_ENTRIES + 4}`)?.data).toBe(MAX_ENTRIES + 4);
  });

  test("restored entries are marked until read, writes can wait for that, and never-old paths are refused", async () => {
    listen("/api/a");
    seed([{ url: "/api/a", path: "/api/a", data: 1 }, { url: "/api/needs", path: "/api/needs", data: 1 }]);
    expect(peek("/api/needs")).toBeUndefined();
    expect(peek("/api/a")?.restored).toBe(true);
    let waited = false;
    const done = whenFresh(10_000).then(() => (waited = true));
    read("/api/a", { force: false });
    expect(waited).toBe(false);
    await asked[0]!.answer(1);
    await done;
    expect(peek("/api/a")?.restored).toBeUndefined();
  });
});
