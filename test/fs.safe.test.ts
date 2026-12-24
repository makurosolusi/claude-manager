import { afterAll, afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FS_SAFE_TIMEOUT_MS, resetFsSafe, safeExists, safeLstat, safeReaddir, safeRealpath, safeStat } from "../src/host/fs.safe.ts";
import { helperMain } from "../src/host/fs.safe.helper.ts";

// The host must never block on a path it does not control (docs/decisions/2026-12-16-host-fs-never-blocks.md).

const LAG_LIMIT_MS = 200;
const TICK_MS = 10;
/** Slack for spawning a fresh helper on a loaded machine. */
const SPAWN_SLACK_MS = 1_500;

let dir = "";
let fifo = "";
beforeAll(() => {
  dir = realpathSync.native(mkdtempSync(join(tmpdir(), "fs-safe-")));
  fifo = join(dir, "fifo");
  const made = Bun.spawnSync(["mkfifo", fifo]);
  if (made.exitCode !== 0) throw new Error(`mkfifo ${fifo} exited ${made.exitCode}: ${made.stderr.toString()}`);
});
afterEach(() => resetFsSafe());
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Runs `fn` while a 10 ms interval measures the worst event-loop lag. */
async function withLag<T>(fn: () => Promise<T>): Promise<{ value: T; lag: number; ms: number }> {
  let lag = 0;
  let last = performance.now();
  const tick = setInterval(() => {
    const now = performance.now();
    lag = Math.max(lag, now - last - TICK_MS);
    last = now;
  }, TICK_MS);
  const t0 = performance.now();
  try {
    const value = await fn();
    return { value, lag, ms: performance.now() - t0 };
  } finally {
    clearInterval(tick);
  }
}

/** A stand-in helper: opens a "fifo" path (a real syscall that never returns), sleeps 3 s on a "slow" one. */
const FAKE_HELPER = `
const fs = require("node:fs");
process.on("message", (m) => {
  if (m.path.endsWith("fifo")) fs.readFileSync(m.path);
  if (m.path.endsWith("slow")) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000);
  process.send({ id: m.id, ok: true, value: ${JSON.stringify({ kind: "other", size: 0, mtimeMs: 0, mode: 0 })} });
});`;
const ANSWERED = { ok: true, value: { kind: "other", size: 0, mtimeMs: 0, mode: 0 } } as const;

test("a writerless FIFO never blocks: fs.safe looks at it without opening it", async () => {
  const { value, lag, ms } = await withLag(() => Promise.all([safeLstat(fifo), safeStat(fifo), safeRealpath(fifo), safeExists(fifo), safeReaddir(fifo)]));
  const [lstat, stat, real, exists, list] = value;
  expect(lstat).toMatchObject({ ok: true, value: { kind: "fifo" } });
  expect(stat).toMatchObject({ ok: true, value: { kind: "fifo" } });
  expect(real).toEqual({ ok: true, value: fifo });
  expect(exists).toEqual({ ok: true, value: true });
  expect(list).toEqual({ ok: false, reason: "missing", code: "ENOTDIR" });
  expect(ms).toBeLessThan(FS_SAFE_TIMEOUT_MS);
  expect(lag).toBeLessThan(LAG_LIMIT_MS);
});

test("a helper stuck opening a FIFO answers unavailable within the timeout and the host keeps running", async () => {
  resetFsSafe({ source: FAKE_HELPER });
  const { value, lag, ms } = await withLag(() => safeStat(fifo));
  expect(value).toEqual({ ok: false, reason: "unavailable" });
  expect(ms).toBeGreaterThanOrEqual(FS_SAFE_TIMEOUT_MS - TICK_MS);
  expect(ms).toBeLessThan(FS_SAFE_TIMEOUT_MS + SPAWN_SLACK_MS);
  expect(lag).toBeLessThan(LAG_LIMIT_MS);
  // The stuck helper was replaced: the next path is answered by a fresh one.
  expect(await safeStat(join(dir, "other"))).toEqual(ANSWERED);
});

test("a slow path times out, stays unavailable (with what is below it) and queued calls move to a new helper", async () => {
  resetFsSafe({ source: FAKE_HELPER });
  const slow = join(dir, "slow");
  const { value, lag } = await withLag(() => Promise.all([safeStat(slow), safeStat(join(dir, "queued"))]));
  expect(value[0]).toEqual({ ok: false, reason: "unavailable" });
  expect(value[1]).toEqual(ANSWERED);
  expect(lag).toBeLessThan(LAG_LIMIT_MS);
  const again = await withLag(() => Promise.all([safeStat(slow), safeReaddir(join(slow, "x"))]));
  expect(again.value).toEqual([{ ok: false, reason: "unavailable" }, { ok: false, reason: "unavailable" }]);
  expect(again.ms).toBeLessThan(TICK_MS * 5); // from the cache, never sent to the helper
});

test("real answers: folders, symlinks, missing paths and readdir kinds", async () => {
  const sub = join(dir, "sub");
  mkdirSync(sub, { recursive: true });
  writeFileSync(join(sub, "f.txt"), "x");
  symlinkSync(sub, join(dir, "link"));
  expect(await safeRealpath(join(dir, "link", "f.txt"))).toEqual({ ok: true, value: join(sub, "f.txt") });
  expect(await safeStat(join(dir, "link"))).toMatchObject({ ok: true, value: { kind: "dir" } });
  expect(await safeLstat(join(dir, "link"))).toMatchObject({ ok: true, value: { kind: "link" } });
  expect(await safeRealpath(join(dir, "gone"))).toEqual({ ok: false, reason: "missing", code: "ENOENT" });
  expect(await safeExists(join(dir, "gone"))).toEqual({ ok: true, value: false });
  const list = await safeReaddir(sub);
  expect(list).toEqual({ ok: true, value: [{ name: "f.txt", kind: "file" }] });
});

test("privacy-protected folders are never looked up, and on macOS neither are autofs points", async () => {
  const paths = [join(dir, "Library", "Containers", "com.example", "Data"), ...(process.platform === "darwin" ? ["/home", "/net/server"] : [])];
  const { value, ms } = await withLag(() => Promise.all(paths.map(safeReaddir)));
  expect(value).toEqual(paths.map(() => ({ ok: false, reason: "unavailable" })));
  expect(ms).toBeLessThan(TICK_MS * 5);
});

// Regression (VPS, home /home/indra): /home was treated as a macOS autofs point, so every folder below it answered
// "unavailable" without the helper ever being asked. A real /home-like path is looked up on Linux.
test.skipIf(process.platform === "darwin")("on Linux a folder under /home is looked up, not refused as autofs", async () => {
  const r = await safeReaddir("/home");
  expect(r.ok || r.reason !== "unavailable").toBe(true); // listed, or missing/denied on a bare box; never the autofs refusal
});

/** The real helper, except that it exits on any path containing "crash". */
const CRASHING_HELPER = `
const on = process.on.bind(process);
process.on = (ev, fn) => on(ev, ev !== "message" ? fn : (m) => { if (m.path.includes("crash")) process.exit(3); fn(m); });
(${String(helperMain)})();`;
const HELPER_DOWN = { ok: false, reason: "unavailable", code: "EHELPER" } as const;
const MIN_LIFE_MS = 1_100;

test("calls lost to a helper crash are retried once; the crashing call answers unavailable", async () => {
  resetFsSafe({ source: CRASHING_HELPER });
  expect(await safeStat(dir)).toMatchObject({ ok: true }); // a helper that has lived a while
  await Bun.sleep(MIN_LIFE_MS);
  const [crashed, queued] = await Promise.all([safeStat(join(dir, "crash")), safeStat(dir)]);
  expect(queued).toMatchObject({ ok: true, value: { kind: "dir" } });
  expect(crashed).toEqual(HELPER_DOWN);
});

/** How long to wait for a helper that ends itself to be gone and reported. */
const EXIT_WAIT_MS = 500;

async function warningsOf(run: () => Promise<void>): Promise<string[]> {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    await run();
    // Other test files in the same run may warn too; only this module's lines count.
    return warn.mock.calls.map((c) => String(c[0])).filter((line) => line.startsWith("fs.safe:"));
  } finally {
    warn.mockRestore();
  }
}

test.each(["SIGTERM", "SIGINT"])("a helper stopped by %s with nothing waiting is a normal stop: no warning", async (signal) => {
  resetFsSafe({ source: `process.on("message", (m) => process.send({ id: m.id, ok: true, value: null }, () => setTimeout(() => process.kill(process.pid, "${signal}"), 20)));` });
  const warnings = await warningsOf(async () => {
    expect((await safeStat(dir)).ok).toBe(true);
    await Bun.sleep(EXIT_WAIT_MS);
  });
  expect(warnings).toEqual([]);
});

test("a helper stopped by SIGTERM while a call waits is still warned about", async () => {
  resetFsSafe({ source: `process.on("message", () => process.kill(process.pid, "SIGTERM"));` });
  const warnings = await warningsOf(async () => {
    expect(await safeStat(dir)).toEqual(HELPER_DOWN);
  });
  expect(warnings).toContain("fs.safe: helper exited (code null, signal SIGTERM); 1 call(s) retried once");
});

test("a helper that dies at start is restarted only after a wait; calls meanwhile answer unavailable at once", async () => {
  resetFsSafe({ source: "process.exit(3)" });
  expect(await safeStat(dir)).toEqual(HELPER_DOWN);
  const { value, ms } = await withLag(() => safeStat(dir));
  expect(value).toEqual(HELPER_DOWN);
  expect(ms).toBeLessThan(TICK_MS * 5); // no new helper inside the back-off window
});
