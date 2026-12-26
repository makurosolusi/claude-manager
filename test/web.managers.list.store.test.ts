import { expect, test } from "bun:test";
import type { ManagerRow } from "../src/server/managers.types.ts";
import { getManagerRows, managersFailed, subscribeManagerRows } from "../src/web/lib/managers.list.store.ts";

const row = (id: string, status = "working") => ({ id, status }) as unknown as ManagerRow;

function setup(initial: ManagerRow[]) {
  const handlers = new Map<string, (f: unknown) => void>();
  const frames = { get length() { return handlers.size; }, 0: (f: unknown) => handlers.get("status")!(f) } as unknown as Array<(f: unknown) => void>;
  const socket = { on: (t: string, fn: (f: unknown) => void) => { handlers.set(t, fn); return () => { handlers.delete(t); }; } } as never;
  const timers = new Map<number, () => void>();
  let n = 0;
  let fetches = 0;
  const deps = {
    fetchRows: async () => { fetches++; return initial; },
    doc: { visibilityState: "visible", addEventListener() {}, removeEventListener() {} },
    timers: { set: (fn: () => void) => { timers.set(++n, fn); return n; }, clear: (h: unknown) => { timers.delete(h as number); } },
  };
  return { socket, deps, frames, handlers, resolveWith: (r: ManagerRow[]) => { initial = r; }, timers, fetches: () => fetches };
}
const settle = () => new Promise((r) => setTimeout(r, 0));

test("two subscribers share one fetch and one timer; the last unsubscribe stops the poll", async () => {
  const t = setup([row("a")]);
  const off1 = subscribeManagerRows(t.socket, () => {}, t.deps);
  const off2 = subscribeManagerRows(t.socket, () => {}, t.deps);
  await settle();
  expect(t.fetches()).toBe(1);
  expect(getManagerRows()?.map((r) => r.id)).toEqual(["a"]);
  expect(t.frames.length).toBe(2);
  off1();
  expect(t.frames.length).toBe(2);
  off2();
  expect(t.frames.length).toBe(0);
  expect(t.timers.size).toBe(0);
  expect(getManagerRows()?.map((r) => r.id)).toEqual(["a"]); // kept for the next page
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

test("a response in flight when the last subscriber leaves does not publish stale rows", async () => {
  let release!: (r: ManagerRow[]) => void;
  const t = setup([]);
  t.deps.fetchRows = () => new Promise((r) => { release = r; });
  const off = subscribeManagerRows(t.socket, () => {}, t.deps);
  off();
  release([row("stale")]);
  await settle();
  expect(getManagerRows()?.map((r) => r.id)).not.toContain("stale");
});

test("a failed read keeps the rows but none at work, says so once, and a good read ends it", async () => {
  const asks = { ...row("c", "needs_you"), workers: 2, stalledWorkers: 1, outside: {} } as unknown as ManagerRow;
  const t = setup([row("a"), row("b", "exited"), asks]);
  let told = 0;
  const off = subscribeManagerRows(t.socket, () => { told++; }, t.deps);
  await settle();
  const good = t.deps.fetchRows;
  t.deps.fetchRows = async () => { throw new Error("host down"); };
  told = 0;
  for (let i = 0; i < 2; i++) { t.handlers.get("connection")!({ up: true }); await settle(); }
  expect(getManagerRows()?.map((r) => [r.id, r.status])).toEqual([["a", "waiting"], ["b", "exited"], ["c", "waiting"]]);
  expect(getManagerRows()?.[2] as object).toEqual({ id: "c", status: "waiting", workers: 0 });
  expect([managersFailed(), told]).toEqual([true, 1]);
  t.deps.fetchRows = good;
  t.handlers.get("connection")!({ up: true });
  await settle();
  expect([managersFailed(), getManagerRows()?.[0]?.status]).toEqual([false, "working"]);
  off();
});

test("an older response does not overwrite a newer status patch; a connection-up frame refetches", async () => {
  const t = setup([row("a")]);
  let release!: (r: ManagerRow[]) => void;
  let slow = false;
  const first = t.deps.fetchRows;
  t.deps.fetchRows = () => (slow ? new Promise((r) => { release = r; }) : first());
  const off = subscribeManagerRows(t.socket, () => {}, t.deps);
  await settle();
  slow = true;
  void t.handlers.get("connection")!({ up: true });
  t.handlers.get("status")!({ type: "status", managerId: "a", status: "exited", manager: row("a", "exited") });
  release([row("a", "working")]);
  await settle();
  expect(getManagerRows()?.[0]?.status).toBe("exited");
  off();
});
