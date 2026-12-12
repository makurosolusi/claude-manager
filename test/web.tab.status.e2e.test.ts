import { expect, test } from "bun:test";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { subscribeManagerRows } from "../src/web/lib/managers.list.store.ts";

// Browser run (Chromium and WebKit, 2026-12-12, dashboard on commit 07783264): with a steady "needs you" tab and nothing
// changing, the favicon href was rewritten about every 3 s (8 writes in 24 s), and while working the animation was
// restarted at frame 0 on each poll (a repeated frame and a short gap). Cause: every poll publishes a new rows array, so
// `useTabStatus` (src/web/lib/tab.status.use.ts) recomputes `status` as a new object and its effect redraws. The store
// should not notify subscribers when a poll returns the same rows.
const row = (id: string, status: string) => ({ id, status }) as unknown as ManagerRow; // test-only

test("a poll that returns the same rows does not notify subscribers again", async () => {
  let tick: (() => void) | undefined;
  const deps = {
    fetchRows: async () => [row("a", "working"), row("b", "needs_you")], // a fresh array of fresh objects on each call
    doc: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} },
    timers: { set: (fn: () => void) => { tick = fn; return 1; }, clear: () => { tick = undefined; } },
  };
  const socket = { on: () => () => {} } as never;
  let notified = 0;
  const off = subscribeManagerRows(socket, () => { notified++; }, deps);
  await new Promise((r) => setTimeout(r, 0));
  expect(notified).toBe(1); // the first load
  tick!(); // one poll with nothing changed
  await new Promise((r) => setTimeout(r, 0));
  expect(notified).toBe(1);
  off();
});
