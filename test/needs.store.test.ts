import { afterEach, expect, test } from "bun:test";
import type { NeedsView } from "../src/needs/needs.types.ts";
import type { ManagersSocket } from "../src/web/lib/managers.socket.ts";
import { getNeeds, NEEDS_POLL_MS, onWork, refreshNeeds, subscribeNeeds } from "../src/web/lib/needs.store.ts";
import type { PollDoc, PollTimers } from "../src/web/lib/poll.visible.ts";

const settle = () => new Promise((r) => setImmediate(r));
const view = (count: number, o: Partial<NeedsView> = {}): NeedsView => ({ at: count, count, items: [], later: 0, partial: [], closed: [], ...o });
const stops: (() => void)[] = [];
afterEach(() => stops.splice(0).forEach((s) => s()));

function rig(o: { you?: string | null; readOnly?: boolean } = {}) {
  const on = new Map<string, Set<(f: unknown) => void>>();
  const socket = { you: o.you === undefined ? "loopback#1" : o.you, on: (e: string, cb: (f: unknown) => void) => { on.set(e, (on.get(e) ?? new Set()).add(cb)); return () => void on.get(e)!.delete(cb); } } as unknown as ManagersSocket;
  const seen = new Set<() => void>();
  const doc = { visibilityState: "visible", addEventListener: (_: string, fn: () => void) => void seen.add(fn), removeEventListener: (_: string, fn: () => void) => void seen.delete(fn) } satisfies PollDoc & Record<string, unknown>;
  const timers: { fn: () => void; ms: number }[] = [];
  const clock: PollTimers = { set: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; }, clear: (h) => void (timers.includes(h as never) && timers.splice(timers.indexOf(h as never), 1)) };
  const r = { reads: 0, reply: (async () => view(0)) as () => Promise<unknown>, told: 0 };
  const start = () => {
    const stop = subscribeNeeds(socket, () => void r.told++, { fetch: () => (r.reads++, r.reply()) as never, doc, timers: clock, readOnly: () => o.readOnly ?? false });
    stops.push(stop);
    return stop;
  };
  const frame = async (type: string, f: object = {}) => { for (const cb of on.get(type) ?? []) cb({ type, ...f }); await settle(); };
  const poll = async () => { for (const t of timers.splice(0)) t.fn(); await settle(); };
  const show = async () => { for (const fn of [...seen]) fn(); await settle(); };
  return Object.assign(r, { start, frame, poll, show, timers, listeners: () => [...on.values()].reduce((n, s) => n + s.size, 0) + seen.size });
}

test("every reader shares one read; the count is the host's, and work, a browser event, a reconnect and a visible tab read again", async () => {
  const r = rig();
  r.reply = async () => view(3);
  r.start();
  r.start();
  await settle();
  expect([r.reads, getNeeds().count, getNeeds().fresh, getNeeds().allClear]).toEqual([1, 3, true, false]);
  const heard: string[][] = [];
  const off = onWork((ids) => void heard.push(ids));
  await r.frame("work", { id: "w1", managerIds: ["m1"] });
  await r.frame("bevent");
  await r.frame("connection", { up: true });
  await r.show();
  expect(r.reads).toBe(5);
  off();
  await r.frame("work", { id: "w2", managerIds: [] });
  expect(heard).toEqual([["m1"]]);
});

test("while events can arrive it does not poll; with the socket down, after a failed read or on a read-only dashboard it does", async () => {
  const r = rig();
  r.start();
  await settle();
  expect(r.timers.map((t) => t.ms)).toEqual([NEEDS_POLL_MS]);
  await r.poll();
  expect(r.reads).toBe(1);
  await r.frame("connection", { up: false });
  await r.poll();
  expect(r.reads).toBe(2);
  const ro = rig({ readOnly: true });
  stops.splice(0).forEach((s) => s());
  ro.start();
  await settle();
  await ro.poll();
  expect(ro.reads).toBe(2);
});

test("a failed read keeps the last list and says so, never all clear; the next good one clears it", async () => {
  const r = rig();
  r.start();
  await settle();
  expect(getNeeds()).toMatchObject({ allClear: true, fresh: true, error: null });
  for (const [bad, message] of [
    [async () => { throw new Error("offline"); }, "offline"],
    [async () => ({ hostDown: true, error: "host down" }), "The app's background service is stopped, so this cannot load."],
  ] as const) {
    r.reply = bad;
    await refreshNeeds();
    expect(getNeeds()).toMatchObject({ view: view(0), fresh: false, allClear: false });
    expect(getNeeds().error?.message).toBe(message);
  }
  r.reply = async () => view(0);
  await r.poll();
  expect(getNeeds().allClear).toBe(true);
  r.reply = async () => view(0, { partial: ["job"] });
  await refreshNeeds();
  expect(getNeeds()).toMatchObject({ fresh: true, allClear: false });
  await r.frame("connection", { up: false });
  expect(getNeeds().fresh).toBe(false);
});

test("a dropped socket takes back freshness, not what the last read found", async () => {
  for (const count of [0, 3]) {
    const r = rig();
    r.reply = async () => view(count);
    const stop = r.start();
    await settle();
    await r.frame("connection", { up: false });
    expect(getNeeds()).toMatchObject({ count, error: null, fresh: false, allClear: count === 0 });
    stop();
  }
});

test("with the socket down and no read that ever worked, nothing is all clear", async () => {
  const r = rig({ you: null });
  const { promise, reject } = Promise.withResolvers<NeedsView>();
  r.reply = () => promise;
  r.start();
  expect(getNeeds()).toMatchObject({ view: null, error: null, allClear: false });
  reject(new Error("offline"));
  await settle();
  expect(getNeeds()).toMatchObject({ view: null, fresh: false, allClear: false });
  expect(getNeeds().error?.message).toBe("offline");
});

test("a change during a read is read once more after it, however many came; readers are told only of a difference", async () => {
  const r = rig();
  const { promise, resolve } = Promise.withResolvers<NeedsView>();
  r.reply = () => promise;
  r.start();
  for (let i = 0; i < 4; i++) await r.frame("work", { managerIds: [] });
  expect(r.reads).toBe(1);
  resolve(view(1));
  await settle();
  await settle();
  expect(r.reads).toBe(2);
  expect(r.told).toBe(1);
});

test("the last reader leaves nothing behind, and a late answer changes nothing", async () => {
  const r = rig();
  const { promise, resolve } = Promise.withResolvers<NeedsView>();
  r.reply = () => promise;
  const stop = r.start();
  stop();
  resolve(view(7));
  await settle();
  expect(getNeeds()).toMatchObject({ view: null, count: 0 });
  expect([r.listeners(), r.timers.length]).toEqual([0, 0]);
  await refreshNeeds(); // a no-op
  expect(r.reads).toBe(1);
});
