import { afterEach, expect, test } from "bun:test";
import { startVisiblePoll, type PollDoc, type PollTimers } from "../src/web/lib/poll.visible.ts";
import { getInbox, subscribeInbox } from "../src/web/lib/use.managers.ts";
import type { ManagersSocket } from "../src/web/lib/managers.socket.ts";

const MS = 5;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A document stand-in whose visibility the test flips. */
function fakeDoc(): PollDoc & { set(v: "visible" | "hidden"): void } {
  const target = new EventTarget();
  const doc = {
    visibilityState: "visible",
    addEventListener: (t: string, fn: () => void) => target.addEventListener(t, fn),
    removeEventListener: (t: string, fn: () => void) => target.removeEventListener(t, fn),
    set(v: "visible" | "hidden") { doc.visibilityState = v; target.dispatchEvent(new Event("visibilitychange")); },
  };
  return doc;
}

/**
 * A hand-driven clock: `advance` fires due timers in order, letting each tick's promise chain settle before the next
 * one, so counts depend on the period alone, never on how loaded the machine is.
 */
function fakeClock() {
  interface T { fn: () => void; at: number; live: boolean }
  let now = 0;
  const queue: T[] = [];
  const settle = () => new Promise((r) => setImmediate(r));
  const timers: PollTimers = {
    set: (fn, ms) => { const t = { fn, at: now + ms, live: true }; queue.push(t); return t; },
    clear: (h) => void ((h as T).live = false),
  };
  return {
    timers,
    pending: () => queue.filter((t) => t.live).length,
    sleep: (ms: number) => new Promise<void>((r) => timers.set(r, ms)),
    async advance(ms: number) {
      const end = now + ms;
      await settle();
      for (;;) {
        const next = queue.filter((t) => t.live && t.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        now = next.at;
        next.live = false;
        next.fn();
        await settle();
      }
      now = end;
    },
  };
}

test("a visible tab polls on the period and stop ends it", async () => {
  const doc = fakeDoc();
  const clock = fakeClock();
  let n = 0;
  const stop = startVisiblePoll(() => { n++; }, MS, doc, clock.timers);
  await clock.advance(MS * 6);
  expect(n).toBe(6);
  stop();
  expect(clock.pending()).toBe(0);
  await clock.advance(MS * 4);
  expect(n).toBe(6);
});

test("polls stop while hidden and resume, with an immediate refresh, when visible again", async () => {
  const doc = fakeDoc();
  const clock = fakeClock();
  let n = 0;
  const stop = startVisiblePoll(() => { n++; }, MS, doc, clock.timers);
  await clock.advance(MS * 3);
  expect(n).toBe(3);
  doc.set("hidden");
  await clock.advance(MS * 6);
  expect(n).toBe(3);
  expect(clock.pending()).toBe(0);
  doc.set("visible");
  expect(n).toBe(4); // resumed at once, not after a full period
  await clock.advance(MS * 4);
  expect(n).toBe(8);
  stop();
});

test("a tab that starts hidden does not poll until shown", async () => {
  const doc = fakeDoc();
  const clock = fakeClock();
  doc.set("hidden");
  let n = 0;
  const stop = startVisiblePoll(() => { n++; }, MS, doc, clock.timers);
  await clock.advance(MS * 4);
  expect(n).toBe(0);
  doc.set("visible");
  expect(n).toBe(1);
  stop();
});

test("the period can be a getter and a slow async fn never overlaps itself", async () => {
  const doc = fakeDoc();
  const clock = fakeClock();
  let running = 0, peak = 0, n = 0, period = MS;
  const slow = async () => { n++; peak = Math.max(peak, ++running); await clock.sleep(MS * 2); running--; };
  const stop = startVisiblePoll(slow, () => period, doc, clock.timers);
  await clock.advance(MS * 10); // each round: wait MS, run for 2 MS, then wait again
  expect(n).toBe(4);
  expect(peak).toBe(1);
  period = MS * 10; // the getter is read before each wait
  await clock.advance(MS * 12);
  expect(n).toBe(5);
  stop();
});

// ---- shared inbox ----

const realFetch = globalThis.fetch;
const realDoc = (globalThis as { document?: unknown }).document;
afterEach(() => { globalThis.fetch = realFetch; (globalThis as { document?: unknown }).document = realDoc; });

test("two inbox subscribers share one fetch loop; it stops with the last", async () => {
  const doc = fakeDoc();
  (globalThis as { document?: unknown }).document = doc;
  const calls: string[] = [];
  globalThis.fetch = (async (url: string) => {
    calls.push(String(url));
    return new Response(JSON.stringify(String(url).includes("approvals") ? { items: [] } : { requests: [] }));
  }) as unknown as typeof fetch;
  const socket = { on: () => () => {} } as unknown as ManagersSocket;

  const offBadge = subscribeInbox(socket, () => {});
  const offPage = subscribeInbox(socket, () => {}); // the same app mounts the inbox twice
  await wait(MS);
  expect(calls.sort()).toEqual(["/api/approvals", "/api/policy/requests"]); // two GETs total, not four
  expect(getInbox().loaded).toBe(true);

  doc.set("hidden");
  await wait(MS * 3);
  const frozen = calls.length;
  await wait(MS * 3);
  expect(calls.length).toBe(frozen);

  offBadge();
  offPage();
  doc.set("visible");
  await wait(MS * 3);
  expect(calls.length).toBe(frozen); // last unsubscribe stopped everything
});
