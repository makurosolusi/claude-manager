import { expect, test } from "bun:test";
import { ClipQueue, SEQ_WAIT_MS, type QueuedClip } from "../src/web/lib/voice.queue.ts";

const at = (id: string, seq: number, turn = "t1", managerId = "m"): QueuedClip => ({ id, seq, turn, managerId });
const endOf = (seq: number, turn = "t1", managerId = "m"): QueuedClip => ({ id: `end-${turn}`, seq, turn, managerId, end: true });
const drain = (q: ClipQueue, now = 0) => { const out: string[] = []; for (let id = q.next(now); id !== null; id = q.next(now)) out.push(id); return out; };

test("clips of a turn come out in seq order", () => {
  const q = new ClipQueue();
  for (const s of [0, 1, 2]) q.push(at(`c${s}`, s), 0);
  expect(drain(q)).toEqual(["c0", "c1", "c2"]);
});

test("out-of-order arrival is put back in order", () => {
  const q = new ClipQueue();
  q.push(at("c2", 2), 0);
  q.push(at("c1", 1), 0);
  expect(q.next(0)).toBeNull(); // seq 0 still on its way
  q.push(at("c0", 0), 10);
  expect(drain(q, 10)).toEqual(["c0", "c1", "c2"]);
});

test("a missing seq is skipped after the wait", () => {
  const q = new ClipQueue();
  q.push(at("c0", 0), 0);
  expect(q.next(0)).toBe("c0");
  q.push(at("c2", 2), 100);
  expect(q.next(100)).toBeNull();
  expect(q.retryIn(100)).toBe(SEQ_WAIT_MS);
  expect(q.next(100 + SEQ_WAIT_MS - 1)).toBeNull();
  expect(q.next(100 + SEQ_WAIT_MS)).toBe("c2");
  expect(q.retryIn(100 + SEQ_WAIT_MS)).toBeNull();
  q.push(at("c1", 1), 5000); // the late one is dropped: its place has passed
  expect(q.next(5000)).toBeNull();
});

test("a missing seq is skipped at once when the end frame arrives", () => {
  const q = new ClipQueue();
  q.push(at("c1", 1), 0);
  q.push(at("c3", 3), 0);
  expect(q.over("m")).toBe(false);
  q.push(endOf(4), 0);
  expect(drain(q)).toEqual(["c1", "c3"]);
  expect(q.over("m")).toBe(true);
});

test("a new turn of the same manager drops what is left of the older one, and its late frames", () => {
  const q = new ClipQueue();
  q.push(at("a0", 0, "t1"), 0);
  q.push(at("a1", 1, "t1"), 0);
  expect(q.next(0)).toBe("a0");
  expect(q.push(at("b0", 0, "t2"), 0)).toBe(true);
  expect(q.push(at("a2", 2, "t1"), 0)).toBe(false);
  expect(q.push(endOf(3, "t1"), 0)).toBe(false);
  expect(drain(q)).toEqual(["b0"]);
  expect(q.over("m")).toBe(false);
});

test("one voice at a time: another manager's newer turn also drops the older one (T-841)", () => {
  const q = new ClipQueue();
  q.push(at("a0", 0, "t1", "m1"), 0);
  q.push(at("a1", 1, "t1", "m1"), 0);
  expect(q.next(0)).toBe("a0");
  q.push(at("b0", 0, "t2", "m2"), 0);
  expect(q.push(at("a2", 2, "t1", "m1"), 0)).toBe(false);
  expect(drain(q)).toEqual(["b0"]);
  expect(q.over("m1")).toBe(false);
});

test("a clip taken ahead goes stale once a newer turn starts; clips of the newest turn and plain clips never do", () => {
  const q = new ClipQueue();
  q.push(at("a0", 0, "t1"), 0);
  q.push(at("a1", 1, "t1"), 0);
  q.push({ id: "n1" }, 0);
  expect(q.next(0)).toBe("n1");
  expect(q.next(0)).toBe("a0");
  expect(q.next(0)).toBe("a1"); // fetched ahead while a0 plays
  expect(q.stale("a1")).toBe(false);
  q.push(at("b0", 0, "t2"), 0);
  expect(q.stale("a1")).toBe(true);
  expect(q.stale("a0")).toBe(true);
  expect(q.next(0)).toBe("b0");
  expect(q.stale("b0")).toBe(false);
  expect(q.stale("n1")).toBe(false);
});

test("over only once the end frame came and every clip was taken; settle forgets the turn", () => {
  const q = new ClipQueue();
  q.push(at("c0", 0), 0);
  q.push(endOf(1), 0);
  expect(q.over("m")).toBe(false);
  expect(q.pending()).toBe(true);
  expect(q.next(0)).toBe("c0");
  expect(q.over("m")).toBe(true);
  q.settle("m");
  expect(q.over("m")).toBe(false);
  expect(q.push(at("c1", 1), 0)).toBe(false);
});

test("the end of a turn never heard only retires it", () => {
  const q = new ClipQueue();
  expect(q.push(endOf(0, "t9"), 0)).toBe(false);
  expect(q.over("m")).toBe(false);
  expect(q.push(at("x", 0, "t9"), 0)).toBe(false);
});

test("clips without a turn play in arrival order; an end frame without one is ignored", () => {
  const q = new ClipQueue();
  q.push({ id: "n1" }, 0);
  q.push({ id: "n2" }, 0);
  expect(q.push({ id: "e", end: true }, 0)).toBe(false);
  expect(drain(q)).toEqual(["n1", "n2"]);
  expect(q.pending()).toBe(false);
});
