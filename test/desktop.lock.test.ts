import { expect, test } from "bun:test";
import { createLock } from "../src/desktop/desktop.lock.ts";
import { IDLE_MS } from "../src/desktop/desktop.types.ts";

const [a, b, c] = ["a", "b", "c"].map((id) => ({ id, name: id.toUpperCase() })) as [{ id: string; name: string }, { id: string; name: string }, { id: string; name: string }];
function clock() {
  let t = 0;
  return { lock: createLock(() => t), pass: (ms: number) => void (t += ms) };
}

test("one holds, the others wait in order, asking twice keeps the place", () => {
  const { lock } = clock();
  expect([lock.take(a), lock.take(b), lock.take(c), lock.take(b), lock.take(a)]).toEqual([0, 1, 2, 1, 0]);
  expect(lock.holder()).toEqual(a);
  expect(lock.queue()).toEqual([b, c]);
});

test("release hands over; a waiter can leave; releasing twice changes nothing", () => {
  const { lock } = clock();
  lock.take(a);
  lock.take(b);
  lock.take(c);
  lock.release(b);
  expect(lock.queue()).toEqual([c]);
  lock.release(a);
  lock.release(a);
  expect(lock.holder()).toEqual(c);
  lock.release(c);
  expect(lock.holder()).toBeNull();
});

test("a holder idle for two minutes loses it; touch keeps it", () => {
  const { lock, pass } = clock();
  lock.take(a);
  lock.take(b);
  pass(IDLE_MS - 1);
  lock.touch(a);
  pass(10);
  lock.take(b);
  pass(IDLE_MS - 11);
  lock.touch(b); // not the holder: no effect
  expect(lock.holder()).toEqual(a);
  pass(1);
  expect(lock.holder()).toEqual(b);
  expect(lock.take(a)).toBe(1);
  pass(9);
  expect(lock.holder()).toEqual(b);
  pass(1);
  expect(lock.holder()).toEqual(a); // b's own time counted from when it last asked
  pass(IDLE_MS - 11);
  expect(lock.holder()).toEqual(a);
  pass(1);
  expect(lock.holder()).toBeNull();
});

test("a place in the queue ends two minutes after it was last asked for; asking again keeps it", () => {
  const { lock, pass } = clock();
  lock.take(a);
  lock.take(b);
  lock.take(c);
  pass(IDLE_MS - 1);
  lock.touch(a);
  expect(lock.take(b)).toBe(1);
  pass(1);
  expect(lock.queue()).toEqual([b]);
  lock.release(a);
  expect(lock.holder()).toEqual(b);
});
