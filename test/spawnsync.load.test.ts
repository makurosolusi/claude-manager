import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { type LoadResult, ROUNDS, SPAWNS_PER_ROUND } from "./spawnsync.load.check.ts";
import { useTempHome } from "./test.home.ts";
import { posixOnly } from "./test.platform.ts";

// The host's spawnSync paths under load (spawnsync.load.check.ts) never hang and leave no zombie. The check runs in its
// own process, killed at HARD_TIMEOUT_MS: a hung spawnSync blocks the thread it runs on, so it cannot time itself.
// Inside a compiled binary: CLAUDE_MANAGER_LOAD_BINARY=dist/qa/claude-manager bun test test/spawnsync.load.test.ts

const unix = posixOnly("ps and a POSIX process table");
const CHECK = join(import.meta.dir, "spawnsync.load.check.ts");
/** A compiled claude-manager to run the same check inside (its embedded Bun, via BUN_BE_BUN); unset skips that test. */
const BINARY_ENV = "CLAUDE_MANAGER_LOAD_BINARY";
const HARD_TIMEOUT_MS = 90_000;
const ctx = useTempHome();

async function runCheck(runtime: string): Promise<LoadResult> {
  const env = { ...process.env, HOME: ctx.home, CLAUDE_CONFIG_DIR: ctx.claude, CLAUDE_MANAGER_HOME: ctx.app, BUN_BE_BUN: "1" };
  const proc = Bun.spawn([runtime, CHECK], { env, stdout: "pipe", stderr: "pipe", timeout: HARD_TIMEOUT_MS, killSignal: "SIGKILL" });
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  // A kill here is the hang this guards against: spawnSync never returned.
  expect({ exit: proc.exitCode, signal: proc.signalCode, err: proc.exitCode === 0 ? "" : err }).toEqual({ exit: 0, signal: null, err: "" });
  const result = JSON.parse(out.trim().split("\n").at(-1)!) as LoadResult;
  console.log(`spawnSync under load (bun ${result.bun}, ${result.execPath}): ${result.calls} calls in ${result.ms} ms, slowest ${result.maxCallMs} ms`);
  return result;
}

function expectClean(r: LoadResult): void {
  expect(r.calls).toBe(ROUNDS * SPAWNS_PER_ROUND);
  expect(r.wrong).toEqual([]);
  expect(r.left).toEqual([]); // no zombie, no busy child left running
}

unix.test("the host's spawnSync paths never hang and leave no zombie while 8 busy children run", async () => {
  const r = await runCheck(process.execPath);
  expect(r.bun).toBe(process.versions.bun);
  expectClean(r);
}, HARD_TIMEOUT_MS + 10_000);

const binary = process.env[BINARY_ENV] ? resolve(process.env[BINARY_ENV]!) : "";
test.skipIf(!binary || process.platform === "win32")("the same check inside the compiled binary (CLAUDE_MANAGER_LOAD_BINARY)", async () => {
  expect(existsSync(binary)).toBe(true);
  const r = await runCheck(binary);
  expect(r.execPath).toBe(binary);
  expectClean(r);
}, HARD_TIMEOUT_MS + 10_000);
