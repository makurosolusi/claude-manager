import { afterAll, afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import type { ManagersSocket } from "../src/web/lib/managers.socket.ts";
import { subscribeNeeds } from "../src/web/lib/needs.store.ts";
import { readQueued, useReadOnWork } from "../src/web/lib/read.queued.ts";
import { installTinyDom, tinyBox } from "./tiny.dom.helpers.ts";

/** A read that stays open until it is ended by hand. */
function held() {
  const ends: { done: () => void; fail: (e: Error) => void }[] = [];
  const read = () => new Promise<void>((done, fail) => { ends.push({ done, fail }); });
  return { ends, read };
}
const settle = () => new Promise((r) => setTimeout(r, 0));

describe("readQueued", () => {
  test("calls during a read make exactly one more, started after the first ended", async () => {
    const h = held();
    const again = readQueued(h.read);
    for (let i = 0; i < 10; i++) again();
    await settle();
    expect(h.ends).toHaveLength(1);
    h.ends[0]!.done();
    await settle();
    expect(h.ends).toHaveLength(2);
    h.ends[1]!.done();
    await settle();
    expect(h.ends).toHaveLength(2);
  });

  test("a failed read is logged, and the waiting one and later ones still run", async () => {
    const log = spyOn(console, "error").mockImplementation(() => undefined);
    const h = held();
    const again = readQueued(h.read);
    again();
    again();
    h.ends[0]!.fail(new Error("host gone"));
    await settle();
    expect(h.ends).toHaveLength(2);
    h.ends[1]!.done();
    await settle();
    again();
    expect(h.ends).toHaveLength(3);
    expect(log).toHaveBeenCalledTimes(1);
    log.mockRestore();
  });

  test("a call after the read ended starts a new one", async () => {
    let n = 0;
    const again = readQueued(async () => { n++; });
    again();
    await settle();
    again();
    await settle();
    expect(n).toBe(2);
  });
});

describe("useReadOnWork", () => {
  const listeners = new Map<string, (frame: unknown) => void>();
  const socket = { you: "loopback#1", on: (e: string, fn: (frame: unknown) => void) => { listeners.set(e, fn); return () => void listeners.delete(e); } } as unknown as ManagersSocket;
  const doc = { visibilityState: "visible", addEventListener() {}, removeEventListener() {} } as const;
  const work = () => listeners.get("work")!({ managerIds: [] });
  let restore = () => {};
  let stop = () => {};
  beforeAll(() => {
    restore = installTinyDom();
    stop = subscribeNeeds(socket, () => undefined, { fetch: async () => ({ at: 1, count: 0, items: [], later: 0, partial: [], closed: [] }), doc, timers: { set: () => 0, clear: () => undefined }, readOnly: () => false });
  });
  // React finishes its own scheduled work first: it still looks for `window`.
  afterAll(async () => { await settle(); stop(); restore(); });

  const unmounts: (() => void)[] = [];
  afterEach(() => unmounts.splice(0).forEach((u) => u()));
  function mount(on: boolean, reload: () => Promise<void>): () => void {
    const Probe = () => { useReadOnWork(on, reload); return null; };
    const root = createRoot(tinyBox());
    flushSync(() => root.render(createElement(Probe)));
    // Effects run after the paint; an empty flush runs them now.
    flushSync(() => {});
    let mounted = true;
    const unmount = () => { if (mounted) flushSync(() => root.unmount()); mounted = false; };
    unmounts.push(unmount);
    return unmount;
  }

  test("five work events during one read make two reads", async () => {
    const h = held();
    mount(true, h.read);
    await settle();
    for (let i = 0; i < 5; i++) work();
    expect(h.ends).toHaveLength(1);
    h.ends[0]!.done();
    await settle();
    expect(h.ends).toHaveLength(2);
    h.ends[1]!.done();
    await settle();
    expect(h.ends).toHaveLength(2);
  });

  test("a waiting read does not start after unmount", async () => {
    const h = held();
    const unmount = mount(true, h.read);
    await settle();
    work();
    work();
    unmount();
    h.ends[0]!.done();
    await settle();
    expect(h.ends).toHaveLength(1);
  });

  test("off reads nothing", async () => {
    const h = held();
    mount(false, h.read);
    await settle();
    work();
    expect(h.ends).toHaveLength(0);
  });
});
