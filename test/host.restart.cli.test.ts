import { afterAll, expect } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MIN_CLAUDE } from "../src/host/health.context.ts";
import { hostCall, pingHost } from "../src/host/host.client.ts";
import { hostSpawnArgv } from "../src/host/host.ensure.ts";
import { HOST_SESSION_ENV } from "../src/host/host.owned.ts";
import type { PingResult } from "../src/host/host.types.ts";
import { useTempHome } from "./test.home.ts";
import { posixOnly } from "./test.platform.ts";

// `host restart` from a terminal exits as soon as it printed its line: no timer or handle is left to keep it alive
// (the helper's wait once held a run from inside a host chat for 135 s after it was done).

const unix = posixOnly("a real host serve and CLI processes");
/** A restart that left nothing behind exits well inside this (the old bug: RESTART_HELPER_WAIT_MS, over 2 min). */
const EXIT_WITHIN_MS = 20_000;
const spawned: number[] = [];
afterAll(() => {
  for (const pid of spawned) for (const target of [-pid, pid]) {
    try {
      process.kill(target, "SIGKILL");
    } catch {
      continue; // ESRCH: already gone
    }
  }
});
const home = useTempHome();

/** test-only `claude` that only answers the probes a host makes at start. */
function probeOnlyClaude(): string {
  const dir = join(home.home, "bin");
  mkdirSync(dir, { recursive: true });
  const bin = join(dir, "claude");
  writeFileSync(bin, ["#!/bin/sh", 'case "$*" in', `  *--version*) echo "${MIN_CLAUDE} (Claude Code)";;`, "  *agents*) echo '[]';;", "esac", "exit 0"].join("\n") + "\n");
  chmodSync(bin, 0o755);
  return bin;
}

async function runRestart(extraEnv: Record<string, string>): Promise<{ ms: number; code: number; out: string }> {
  const env = { ...process.env, CLAUDE_MANAGER_CLAUDE_BIN: probeOnlyClaude() };
  const host = Bun.spawn(hostSpawnArgv(), { cwd: home.home, env, detached: true, stdin: "ignore", stdout: "ignore", stderr: "ignore" });
  spawned.push(host.pid);
  let live: PingResult | null = null;
  for (const end = Date.now() + 15_000; !live && Date.now() < end; await Bun.sleep(100)) live = await pingHost();
  expect(live?.handoff).toBe(1);
  const t0 = Date.now();
  const cli = Bun.spawn([...hostSpawnArgv().slice(0, -2), "host", "restart", "--json"], { cwd: home.home, env: { ...env, ...extraEnv }, stdout: "pipe", stderr: "pipe" });
  const code = await Promise.race([cli.exited, Bun.sleep(EXIT_WITHIN_MS * 2).then(() => (cli.kill("SIGKILL"), -1))]);
  const ms = Date.now() - t0;
  const out = await new Response(cli.stdout).text();
  const next = await pingHost();
  if (next) {
    spawned.push(next.pid);
    await hostCall({ verb: "shutdown", args: {} });
    for (const end = Date.now() + 10_000; (await pingHost()) && Date.now() < end;) await Bun.sleep(100);
  }
  return { ms, code, out };
}

unix.test("from a terminal: `host restart` exits right after its line", async () => {
  const r = await runRestart({});
  expect(r.code).toBe(0);
  expect(JSON.parse(r.out.trim())).toMatchObject({ restarted: true, report: { workLost: 0 } });
  expect(r.ms).toBeLessThan(EXIT_WITHIN_MS);
}, 90_000);

unix.test("from inside a host chat (the detached helper): the CLI exits once the helper answered", async () => {
  const r = await runRestart({ [HOST_SESSION_ENV]: "6f1f3c2e-8a4b-4f6d-9c1e-2b7a5d3e4f10" });
  expect(r.code).toBe(0);
  expect(JSON.parse(r.out.trim().split("\n").at(-1)!)).toMatchObject({ restarted: true, report: { workLost: 0 } });
  expect(r.ms).toBeLessThan(EXIT_WITHIN_MS);
}, 90_000);
