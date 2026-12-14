import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { MIN_CLAUDE } from "../src/host/health.context.ts";
import { hostCall, pingHost } from "../src/host/host.client.ts";
import { ensureHost, HOST_START_CAP } from "../src/host/host.ensure.ts";
import { restartHostReport, waitHostExit, type RestartHostDeps } from "../src/host/host.restart.ts";
import { readStarts } from "../src/host/host.state.ts";
import type { PingResult } from "../src/host/host.types.ts";
import { useTempHome } from "./test.home.ts";
import { posixOnly } from "./test.platform.ts";

// `host restart` and the crash-loop start cap: a deliberate restart never leaves no host behind (the cap used to refuse
// the new host after the old one had already handed off and exited), and a restart that is refused keeps the old host.

const unix = posixOnly("a real host serve");
const RESTARTS = HOST_START_CAP + 1; // one more than the cap allows within its window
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

// Each test stops the host it left running before the temp HOME's leak guard runs.
afterEach(async () => {
  const live = await pingHost();
  if (!live) return;
  await hostCall({ verb: "shutdown", args: {} });
  await waitHostExit(live.pid);
});

unix.test(`${RESTARTS} quick restarts of a real host: a host answers after each, and none counts toward the crash-loop cap`, async () => {
  // Restored after: every test file shares this process, and a later one would resolve claude to this removed stub.
  const savedBin = process.env.CLAUDE_MANAGER_CLAUDE_BIN;
  process.env.CLAUDE_MANAGER_CLAUDE_BIN = probeOnlyClaude();
  try {
    let pid = (await ensureHost({ allowStart: true })).pid;
    for (let i = 1; i <= RESTARTS; i++) {
      const r = await restartHostReport().catch((err: unknown) => err);
      expect(r instanceof Error ? `restart ${i}: ${r.message}` : `restart ${i}: ok`).toBe(`restart ${i}: ok`);
      const live = await pingHost();
      expect(live?.pid).toBe((r as { pid: number }).pid);
      expect(live?.pid).not.toBe(pid);
      pid = live!.pid;
    }
    // Only the first start counts; the crash-loop cap itself is covered in host.daemon.test.ts ("restart cap: a 4th start…").
    expect(readStarts()).toHaveLength(1);
  } finally {
    if (savedBin === undefined) delete process.env.CLAUDE_MANAGER_CLAUDE_BIN;
    else process.env.CLAUDE_MANAGER_CLAUDE_BIN = savedBin;
  }
}, 120_000);

/** test-only: restartHostReport fakes around a live old host (pid 4242) whose clock reads `now`. */
function fakes(blocker: string | null, now: number) {
  const seen = { calls: [] as string[], ended: false, started: false };
  const d: RestartHostDeps = {
    // The new host answers with its boot report at once, so the report's wait ends (the clock below never moves).
    ping: async () => (seen.started ? { pid: 4343, handoff: 1, boot: { reattached: 0, resumed: 0, replayMs: 0, lost: 0 } } : { pid: 4242, handoff: 1 }) as PingResult,
    call: (async (req: { verb: string }) => (seen.calls.push(req.verb), req.verb === "list" ? { managers: [] } : { stopping: true })) as never,
    end: async () => void (seen.ended = true),
    start: async () => ((seen.started = true), { pid: 4343 }),
    blocker: () => blocker,
    silentPid: () => null,
    now: () => now,
    sleep: async () => {},
  };
  return { d, seen };
}

test("a restart that can't start the next host is refused before the old one is stopped, and says it keeps running", async () => {
  const { d, seen } = fakes("socket path too long", 1000); // test-only reason
  const err = await restartHostReport(d).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(CliError);
  expect((err as Error).message).toBe("host restart refused, the running host (pid 4242) was not stopped and keeps running: socket path too long");
  expect(seen).toEqual({ calls: [], ended: false, started: false });
});

test("report.ms runs from the caller's start (`since`) to the new host's ping, not from the restart call", async () => {
  const { d } = fakes(null, 5000);
  const r = await restartHostReport(d, 4670);
  expect(r?.pid).toBe(4343);
  expect(r?.report.ms).toBe(330);
});
