// useHeld and the age line (docs/plans/chat-keeps.md, 2A): the last answer is there on the first draw, and says when it is old.
import { afterAll, afterEach, beforeAll, expect, setSystemTime, spyOn, test } from "bun:test";
import { Profiler } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { ViewAge } from "../src/web/components/view.age.tsx";
import { hold, heldEntries, LATE_MS, lateSince, OLD_MS, peek, heldKey, resetStore, seed, subscribe, whenFresh } from "../src/web/lib/api.store.ts";
import * as lookup from "../src/web/lib/chat.paths.lookup.ts";
import { useHeld, type Held } from "../src/web/lib/held.use.ts";
import { noteOpened, type Mention } from "../src/web/lib/results.shown.ts";
import { useShownResults } from "../src/web/lib/results.use.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

let restore = () => {};
let root: Root | null = null;
beforeAll(() => { restore = installTinyDom(); });
afterEach(() => {
  flushSync(() => root?.unmount());
  root = null;
  setSystemTime();
  resetStore();
});
afterAll(async () => { await Bun.sleep(20); restore(); });

let seen: Held<{ n: number }>;
let draws = 0;
function Card({ name }: { name: string | null }) { seen = useHeld(name); return null; }
const open = (name: string | null) => {
  root = createRoot(tinyBox());
  flushSync(() => root!.render(<Profiler id="card" onRender={() => { draws++; }}><Card name={name} /></Profiler>));
};
const close = async () => { flushSync(() => root!.unmount()); root = null; await Bun.sleep(5); };

test("a card shown again draws the last answer first, however long ago it was", async () => {
  open("chat:m1");
  expect([seen.data, seen.okAt, seen.restored]).toEqual([undefined, undefined, false]);
  flushSync(() => seen.hold({ n: 1 }));
  expect(seen.data).toEqual({ n: 1 });
  const at = seen.okAt!;
  await close();
  setSystemTime(new Date(Date.now() + 30 * 60_000));
  open("chat:m1");
  expect([seen.data, seen.okAt, seen.restored]).toEqual([{ n: 1 }, at, false]);
});

test("an unchanged answer draws nothing again, and every reader of the name gets a new one", () => {
  open("ui:x");
  flushSync(() => seen.hold({ n: 1 }));
  draws = 0;
  flushSync(() => seen.hold({ n: 1 }));
  expect(draws).toBe(0);
  flushSync(() => hold("ui:x", { n: 2 }));
  expect([draws, seen.data?.n]).toEqual([1, 2]);
});

test("what comes from before a reload is marked until it is read, keeps its time, and delays no write", async () => {
  const okAt = Date.now() - 5 * 60_000;
  seed([{ url: "cm:chat:m1", path: "chat:m1", data: { n: 1 }, okAt }]);
  open("chat:m1");
  expect([seen.data, seen.okAt, seen.restored]).toEqual([{ n: 1 }, okAt, true]);
  const before = Date.now();
  await whenFresh(2_000);
  expect(Date.now() - before).toBeLessThan(200);
  flushSync(() => seen.hold({ n: 1 }));
  expect(seen.restored).toBe(false);
  expect(seen.okAt).toBeGreaterThan(okAt);
});

test("null holds nothing, and what must never be old is not kept", () => {
  open(null);
  seen.hold({ n: 1 });
  expect(seen.data).toBeUndefined();
  hold("/api/approvals", { n: 1 });
  expect(peek(heldKey("/api/approvals"))).toBeUndefined();
});

test("a kept chat or card has no read of its own, so it is never late", () => {
  const now = Date.now();
  seed(["chat:m1", "ui:x"].map((path) => ({ url: `cm:${path}`, path, data: {}, okAt: now - OLD_MS - 1000 })));
  const offs = ["chat:m1", "ui:x"].map((name) => subscribe(heldKey(name), () => {}));
  expect(lateSince(now + LATE_MS + 50)).toBeNull();
  for (const off of offs) off();
});

test("only a listener that reads makes an entry late, however listeners come and go", () => {
  const now = Date.now();
  const okAt = now - OLD_MS - 1000;
  seed([{ url: "/api/roles", path: "/api/roles", data: {}, okAt }]);
  const key = "/api/roles";
  const late = () => lateSince(Date.now() + LATE_MS + 50);
  const looks = subscribe(key, () => {}, false);
  expect(late()).toBeNull();
  const reads = subscribe(key, () => {});
  expect(late()).toBe(okAt);
  reads();
  reads();
  expect(late()).toBeNull();
  const again = subscribe(key, () => {});
  looks();
  looks();
  expect(late()).toBe(okAt);
  again();
  expect(late()).toBeNull();
});

test("the age shows only for old data whose read is late, or when the service is off", () => {
  const box = tinyBox();
  root = createRoot(box);
  const draw = (error?: Error) => { flushSync(() => root!.render(<ViewAge error={error} />)); return box.textContent; };
  const now = Date.now();
  seed([{ url: "/api/roles", path: "/api/roles", data: {}, okAt: now - OLD_MS - 1000 }]);
  const off = subscribe("/api/roles", () => {});
  expect([lateSince(now), draw()]).toEqual([null, ""]);
  setSystemTime(new Date(now + LATE_MS + 50));
  expect(draw()).toMatch(/^as of \d\d:\d\d$/);
  resetStore();
  hold("ui:x", { n: 1 });
  expect(draw()).toBe("");
  expect(draw(new Error("GET /api/meta failed", { cause: new TypeError("Failed to fetch") }))).toMatch(/^as of /);
  off();
});

let results: string[] = [];
function Results({ replies }: { replies?: Mention[] }) { results = useShownResults("m1", replies, "p").map((r) => r.path); return null; }

/** Does `before` on chat m1 eleven hours ago, reloads, and shows the chat again with no reply naming a file. */
async function reloadedChat(before: () => void, replies?: Mention[]) {
  const file: lookup.FileInfo = { real: "/p/a.pdf", dir: false, size: 1, preview: "pdf", open: false, project: "p", rel: "a.pdf" };
  const spy = spyOn(lookup, "lookupPath").mockImplementation(async () => file);
  let box = tinyBox();
  const draw = async (said?: Mention[]) => {
    flushSync(() => root!.render(<><Results replies={said} /><ViewAge error={undefined} /></>));
    await Bun.sleep(20);
  };
  try {
    setSystemTime(new Date(Date.now() - 11 * 60 * 60_000));
    root = createRoot(box);
    before();
    await draw(replies);
    const kept = heldEntries().map(({ entry }) => entry);
    await close();
    resetStore();
    setSystemTime();
    seed(kept);
    box = tinyBox();
    root = createRoot(box);
    await draw();
    setSystemTime(new Date(Date.now() + LATE_MS + 2_000));
    await draw();
    return box.textContent;
  } finally {
    spy.mockRestore();
  }
}

test("files opened from a chat long ago stay shown after a reload, without an age line", async () => {
  const age = await reloadedChat(() => noteOpened("m1", "a.pdf"));
  expect([results, age, lateSince()]).toEqual([["a.pdf"], "", null]);
});

test("the list drawn from a reply long ago stays after a reload, without an age line", async () => {
  const age = await reloadedChat(() => {}, [{ path: "a.pdf" }]);
  expect([results, age, lateSince()]).toEqual([["a.pdf"], "", null]);
});
