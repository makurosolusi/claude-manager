import { afterEach, beforeEach, expect, jest, spyOn, test } from "bun:test";
import { CALL_TRIES_MS, dropUnsent, resetUnsent, sendCalled, unsentCalls, UNSENT_KEY, type Unsent } from "../src/web/lib/call.unsent.ts";
import { ManagersApiError, NotConfirmedError } from "../src/web/lib/managers.client.ts";

// His words after "hai manager" outlive a dashboard that does not answer (T-2760).

const g = globalThis as Record<string, unknown>;
const saved = g.localStorage;
const START = 1_800_000_000_000;
let mem: Map<string, string>;
let full: boolean;
let warn: ReturnType<typeof spyOn>;

const w = (uuid: string, at = Date.now()): Unsent => ({ id: "m-1", text: `words ${uuid}`, uuid, at });
const down = () => Promise.reject(new ManagersApiError("POST", "messages", 0, ""));
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
async function pass(ms: number): Promise<void> { for (let t = 0; t < ms; t += 500) { jest.advanceTimersByTime(500); await settle(); } }

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(START);
  mem = new Map(); full = false;
  g.localStorage = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => { if (full) throw new Error("full"); mem.set(k, v); }, removeItem: (k: string) => { if (full) throw new Error("full"); mem.delete(k); } };
  warn = spyOn(console, "warn").mockImplementation(() => undefined);
  resetUnsent();
});
afterEach(() => { jest.useRealTimers(); warn.mockRestore(); resetUnsent(); g.localStorage = saved; });

test("asked again until it arrives, far beyond half a minute; kept in the browser meanwhile and gone afterwards", async () => {
  let asks = 0, up = false, arrived: unknown;
  void sendCalled(w("a"), () => { asks++; return up ? Promise.resolve("ok") : down(); }).then((r) => { arrived = r; });
  await settle();
  expect([asks, unsentCalls().map((x) => x.uuid)]).toEqual([1, ["a"]]);
  await pass(90_000);
  expect(asks).toBeGreaterThan(25);
  expect(arrived).toBeUndefined();
  up = true;
  await pass(3000);
  expect([arrived, mem.has(UNSENT_KEY)]).toEqual(["ok", false]);
});

test("ten minutes after he said it nothing is sent any more; the words stay on the list until someone has told him", async () => {
  let failed: unknown;
  sendCalled(w("a"), down).catch((e: unknown) => { failed = e; });
  await pass(CALL_TRIES_MS + 5000);
  expect(failed).toBeInstanceOf(NotConfirmedError);
  expect(unsentCalls()).toHaveLength(1);
  expect([dropUnsent("a"), dropUnsent("a"), unsentCalls()]).toEqual([true, false, []]);
  let asked = false;
  await sendCalled(w("old", Date.now() - CALL_TRIES_MS), async () => { asked = true; }).catch((e: unknown) => { failed = e; });
  expect([asked, failed instanceof NotConfirmedError]).toEqual([false, true]);
});

test("two calls go in the order he said them; a refusal of the first is told at once and does not hold up the second", async () => {
  const order: string[] = [];
  let up = false, why: unknown;
  const first = sendCalled(w("a", START), () => { if (!up) return down(); order.push("a"); return Promise.reject(new ManagersApiError("POST", "messages", 404, "Gone.")); }).catch((e: unknown) => { why = e; });
  const second = sendCalled(w("b", START + 1), async () => void order.push("b"));
  await pass(5000);
  expect([order, unsentCalls().map((x) => x.uuid)]).toEqual([[], ["a", "b"]]);
  up = true;
  await pass(4000);
  await Promise.all([first, second]);
  expect(order).toEqual(["a", "b"]);
  expect((why as ManagersApiError).status).toBe(404);
  expect(unsentCalls().map((x) => x.uuid)).toEqual(["a"]);
});

test("storage that is full, or holds something else, loses nothing in this page", async () => {
  mem.set(UNSENT_KEY, "{broken");
  expect(unsentCalls()).toEqual([]);
  mem.set(UNSENT_KEY, JSON.stringify([{ id: 1 }, null, w("kept")]));
  expect(unsentCalls().map((x) => x.uuid)).toEqual(["kept"]);
  full = true;
  let up = false;
  const sent = sendCalled(w("b"), () => (up ? Promise.resolve("ok") : down()));
  await pass(2000);
  expect(unsentCalls().map((x) => x.uuid)).toContain("b");
  expect(warn).toHaveBeenCalled();
  up = true;
  await pass(4000);
  expect(await sent).toBe("ok");
  expect(unsentCalls().map((x) => x.uuid)).not.toContain("b");
});
