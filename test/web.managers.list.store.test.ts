import { expect, test } from "bun:test";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { getManagerRows, subscribeManagerRows } from "../src/web/lib/managers.list.store.ts";

const row = (id: string, status = "working") => ({ id, status }) as unknown as ManagerRow;

function setup(initial: ManagerRow[]) {
  const frames: Array<(f: unknown) => void> = [];
  const socket = { on: (_t: string, fn: (f: unknown) => void) => { frames.push(fn); return () => frames.splice(frames.indexOf(fn), 1); } } as never;
  const timers = new Map<number, () => void>();
  let n = 0;
  let fetches = 0;
  const deps = {
    fetchRows: async () => { fetches++; return initial; },
    doc: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} },
    timers: { set: (fn: () => void) => { timers.set(++n, fn); return n; }, clear: (h: unknown) => { timers.delete(h as number); } },
  };
  return { socket, deps, frames, timers, fetches: () => fetches };
}
const settle = () => new Promise((r) => setTimeout(r, 0));

test("two subscribers share one fetch and one timer; the last unsubscribe stops the poll", async () => {
  const t = setup([row("a")]);
  const off1 = subscribeManagerRows(t.socket, () => {}, t.deps);
  const off2 = subscribeManagerRows(t.socket, () => {}, t.deps);
  await settle();
  expect(t.fetches()).toBe(1);
  expect(getManagerRows()?.map((r) => r.id)).toEqual(["a"]);
  expect(t.frames.length).toBe(1);
  off1();
  expect(t.frames.length).toBe(1);
  off2();
  expect(t.frames.length).toBe(0);
  expect(t.timers.size).toBe(0);
  expect(getManagerRows()).toBeNull();
});

test("a status frame patches its row, and a waiting one refetches at once", async () => {
  const t = setup([row("a"), row("b")]);
  const off = subscribeManagerRows(t.socket, () => {}, t.deps);
  await settle();
  t.frames[0]!({ type: "status", managerId: "a", status: "exited", manager: row("a", "exited") });
  expect(getManagerRows()?.find((r) => r.id === "a")?.status).toBe("exited");
  expect(t.fetches()).toBe(1);
  t.frames[0]!({ type: "status", managerId: "b", status: "needs_you", manager: row("b", "needs_you") });
  await settle();
  expect(t.fetches()).toBe(2);
  off();
});
