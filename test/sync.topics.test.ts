import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import type { Topic, Versions } from "../src/server/topics.ts";
import { DATA_STEP, noteTopics, useApi } from "../src/web/lib/api.client.ts";
import { resetStore } from "../src/web/lib/api.store.ts";
import type { PollTimers } from "../src/web/lib/poll.visible.ts";
import { SAFETY_REFRESH_MS, startSync, type SyncMetaState } from "../src/web/lib/sync.meta.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

const realFetch = globalThis.fetch;
const settle = () => Bun.sleep(5);
const MINUTE_MS = 60_000;

/** The server's side of the story: what /api/meta answers and how often each path was asked. */
let topics: Versions | undefined;
let changedAt: string | null;
let asked: string[] = [];
const reads = (path: string) => asked.filter((u) => u.split("?")[0] === path).length;
const versionsOf = (boot: string, moved: Partial<Record<Topic, number>> = {}): Versions => ({ boot, v: { usage: 0, managers: 0, config: 0, tasks: 0, other: 0, ...moved } });

beforeEach(() => {
  asked = [];
  topics = versionsOf("a");
  changedAt = null;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    asked.push(String(input));
    return Response.json(String(input) === "/api/meta" ? { changed_at: changedAt, interval_ms: 5000, topics } : { ok: true });
  }) as typeof fetch;
});
afterEach(() => {
  resetStore();
  noteTopics(undefined);
  globalThis.fetch = realFetch;
});

describe("a data tick in a component", () => {
  let restore = (): void => undefined;
  let root: Root;
  beforeAll(() => { restore = installTinyDom(); });
  afterAll(async () => { await settle(); restore(); });
  beforeEach(() => { root = createRoot(tinyBox()); });
  afterEach(() => flushSync(() => root.unmount()));

  function Read({ tick, since }: { tick: number; since: number }) {
    useApi("/api/config", {}, tick);
    useApi("/api/overview", { since: String(since), range: "24h" }, tick);
    useApi("/api/notes", {}, tick);
    return null;
  }
  const show = async (tick: number, since = tick) => {
    flushSync(() => root.render(createElement(Read, { tick, since })));
    await settle();
  };
  const counts = () => [reads("/api/config"), reads("/api/overview"), reads("/api/notes")];

  test("reads only what the server says changed; other paths read on any change", async () => {
    noteTopics(topics);
    await show(0);
    expect(counts()).toEqual([1, 1, 1]);
    await show(DATA_STEP); // nothing changed, only `since` slid
    expect(counts()).toEqual([1, 1, 1]);
    noteTopics(versionsOf("a", { usage: 1 }));
    await show(2 * DATA_STEP);
    expect(counts()).toEqual([1, 2, 2]);
    noteTopics(versionsOf("a", { usage: 1, config: 1 })); // an outside change of config.json
    await show(3 * DATA_STEP);
    expect(counts()).toEqual([2, 2, 3]);
  });

  test("a retry or a page's own timer always reads, also together with a data tick", async () => {
    noteTopics(topics);
    await show(0);
    await show(1);
    expect(counts()).toEqual([2, 2, 2]);
    await show(DATA_STEP + 2);
    expect(counts()).toEqual([3, 3, 3]);
  });

  test("a new boot id reads all again", async () => {
    noteTopics(topics);
    await show(0);
    noteTopics(versionsOf("b"));
    await show(DATA_STEP);
    expect(counts()).toEqual([2, 2, 2]);
  });

  test("an older server without topics is read on every data tick", async () => {
    topics = undefined;
    await show(0);
    await show(DATA_STEP);
    expect(counts()).toEqual([2, 2, 2]);
  });
});

describe("the meta poll", () => {
  /** A clock the test moves; each due timer runs and its request settles before the next. */
  function clock() {
    let now = 0;
    let ids = 0;
    const due = new Map<number, { at: number; fn: () => void }>();
    const timers: PollTimers = {
      set: (fn, ms) => (due.set(++ids, { at: now + ms, fn }), ids),
      clear: (id) => void due.delete(id as number),
    };
    const run = async (ms: number) => {
      const end = now + ms;
      for (;;) {
        const next = [...due].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > end) break;
        due.delete(next[0]);
        now = next[1].at;
        next[1].fn();
        await settle();
      }
      now = end;
    };
    return { timers, run, now: () => now };
  }
  const page = async (up: boolean) => {
    const listeners = new Map<string, (frame: never) => void>();
    const socket = { up, on: (event: string, cb: (frame: never) => void) => (listeners.set(event, cb), () => void listeners.delete(event)) };
    let state: SyncMetaState = { meta: undefined, error: undefined, dataVersion: 0 };
    const c = clock();
    const doc = { visibilityState: "visible", addEventListener: () => {}, removeEventListener: () => {} };
    const sync = startSync(socket as never, (u) => (state = u(state)), { doc, timers: c.timers, now: c.now });
    await settle();
    return {
      ...c,
      sync,
      ticks: () => state.dataVersion / DATA_STEP,
      emit: async (event: string, frame: unknown) => {
        listeners.get(event)!(frame as never);
        await settle();
      },
      connection: async (next: boolean) => {
        socket.up = next;
        listeners.get("connection")!({ up: next } as never);
        await settle();
      },
    };
  };
  const perMinute = async (p: Awaited<ReturnType<typeof page>>) => {
    const before = reads("/api/meta");
    await p.run(MINUTE_MS);
    return reads("/api/meta") - before;
  };

  test("an idle page asks twice a minute with the socket up, against twelve with an older server", async () => {
    const live = await page(true);
    await live.run(10_000); // the wait chosen before the first answer
    expect(await perMinute(live)).toBe(2);
    live.sync.stop();
    topics = undefined;
    noteTopics(undefined);
    const old = await page(true);
    expect(await perMinute(old)).toBe(12);
    old.sync.stop();
  });

  test("a dropped socket brings back the 5 s poll, and the reconnect reads all", async () => {
    const p = await page(true);
    await p.connection(false);
    expect(await perMinute(p)).toBe(12);
    expect(p.ticks()).toBe(0);
    await p.connection(true);
    expect(p.ticks()).toBe(1);
    p.sync.stop();
  });

  test("a changed frame asks at once and ticks once; the same counters do nothing", async () => {
    const p = await page(true);
    const before = reads("/api/meta");
    await p.emit("changed", topics);
    expect(reads("/api/meta")).toBe(before);
    topics = versionsOf("a", { config: 1 });
    await p.emit("changed", topics);
    expect([reads("/api/meta") - before, p.ticks()]).toEqual([1, 1]);
    p.sync.stop();
  });

  test("a change made outside reaches the page by the poll alone, as does a new boot", async () => {
    const p = await page(true);
    topics = versionsOf("a", { managers: 1 });
    await p.run(MINUTE_MS / 2);
    expect(p.ticks()).toBe(1);
    topics = versionsOf("b");
    await p.run(MINUTE_MS / 2);
    expect(p.ticks()).toBe(2);
    p.sync.stop();
  });

  test("everything is read again every five minutes", async () => {
    const p = await page(true);
    await p.run(SAFETY_REFRESH_MS + MINUTE_MS / 2);
    expect(p.ticks()).toBe(1);
    p.sync.stop();
  });

  test("an older server still moves dataVersion with changed_at", async () => {
    topics = undefined;
    const p = await page(false);
    changedAt = "2026-12-25T10:00:00Z";
    await p.run(5_000);
    expect(p.ticks()).toBe(1);
    p.sync.stop();
  });
});
