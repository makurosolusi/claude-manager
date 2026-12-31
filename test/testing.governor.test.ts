import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { allowFull } from "../src/testing/test.full.ts";
import { busyReason, MAX_LOAD_PER_CPU, MIN_FREE_MEMORY, withTestRunSlot, type Machine } from "../src/testing/test.governor.ts";

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "cm-gov-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const roomy: Machine = { freeMemory: 0.5, load: 0.1, cpus: 8 };
const slot = (project: string, extra: object = {}) => ({ project, lockPath: join(dir, "run.lock"), waitMs: 200, pollMs: 20, machine: () => roomy, ...extra });

test("low memory and high load are refused with a plain reason", () => {
  expect(busyReason({ ...roomy, freeMemory: MIN_FREE_MEMORY / 2 })).toMatch(/^Only \d+% memory free/);
  expect(busyReason({ ...roomy, load: 8 * MAX_LOAD_PER_CPU + 1 })).toMatch(/load/);
  expect(busyReason(roomy)).toBeNull();
});

test("a busy machine makes the run wait, then refuse", async () => {
  const low = () => ({ ...roomy, freeMemory: 0.01 });
  await expect(withTestRunSlot(slot("p", { machine: low }), async () => "ran")).rejects.toThrow(/Only 1% memory free/);
  expect(existsSync(join(dir, "run.lock"))).toBe(false);
});

test("a second run is refused while the first holds the lock, and works after it is released", async () => {
  let release!: () => void;
  const held = new Promise<void>((r) => { release = r; });
  let started!: () => void;
  const up = new Promise<void>((r) => { started = r; });
  const first = withTestRunSlot(slot("alpha"), async () => { started(); await held; return 1; });
  await up;
  expect(JSON.parse(readFileSync(join(dir, "run.lock.info"), "utf8"))).toEqual({ pid: process.pid, project: "alpha" });
  await expect(withTestRunSlot(slot("beta"), async () => 2)).rejects.toThrow(`Another test run (pid ${process.pid}, project alpha) is running`);
  release();
  expect(await first).toBe(1);
  expect(existsSync(join(dir, "run.lock"))).toBe(false);
  expect(existsSync(join(dir, "run.lock.info"))).toBe(false);
  expect(await withTestRunSlot(slot("beta"), async () => 2)).toBe(2);
});

test("the lock is released when the run throws", async () => {
  await expect(withTestRunSlot(slot("p"), async () => { throw new Error("boom"); })).rejects.toThrow("boom");
  expect(existsSync(join(dir, "run.lock"))).toBe(false);
});

test("--full is refused without CI or approval, and the refusal says to go on, not to ask", () => {
  let msg = "";
  try { allowFull("/proj", undefined, {}, join(dir, "d.jsonl")); } catch (e) { msg = (e as Error).message; }
  expect(msg).toContain("go on with targeted tests");
  expect(msg).toContain("--owner-approved");
  expect(msg).not.toMatch(/ask the owner|May I run/i);
  expect(existsSync(join(dir, "d.jsonl"))).toBe(false);
});

test("--full is allowed in CI, and with an owner reason that lands in the decision log", () => {
  const log = join(dir, "d.jsonl");
  expect(allowFull("/proj", undefined, { CI: "true" }, log)).toBe("ci");
  expect(existsSync(log)).toBe(false);
  expect(() => allowFull("/proj", "yes", {}, log)).toThrow(/at least 10 characters/);
  expect(allowFull("/proj", "owner asked for a release check", {}, log)).toBe("owner");
  const rec = JSON.parse(readFileSync(log, "utf8").trim());
  expect(rec).toMatchObject({ project: "/proj", worker: "test --full", decision: "granted", reason: "owner asked for a release check" });
});
