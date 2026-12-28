import { describe, expect, spyOn, test } from "bun:test";
import { existsSync } from "node:fs";
import { stopDeps, stopWait } from "../src/commands/host.command.ts";
import { runUninstall } from "../src/commands/uninstall.command.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { pingHost } from "../src/host/host.client.ts";
import { runDaemon } from "../src/host/host.daemon.ts";
import { hostPidPath, hostStoppedPath } from "../src/host/host.paths.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { useTempHome } from "./test.home.ts";

// Owner decision (T-418): uninstalling the last install also stops the host, so no `host serve` keeps running managers.

useTempHome();

async function uninstallLog(args: string[]): Promise<string> {
  const log = spyOn(console, "log").mockImplementation(() => {});
  try {
    expect(await runUninstall(args, { env: {} })).toBe(0);
    return log.mock.calls.map((c) => String(c[0])).join("\n");
  } finally {
    log.mockRestore();
  }
}

describe("uninstall stops the host", () => {
  test("a dry run leaves the host up; the last install's uninstall stops it and suspends its managers", async () => {
    await install(resolveTarget("user"), await loadConfig());
    let suspended = 0;
    const d = await runDaemon({ onShutdown: () => void suspended++ });
    // The daemon runs in this process, so "pid exited" is stood in by its pid file going away.
    const orig = stopWait.isAlive;
    stopWait.isAlive = () => existsSync(hostPidPath());
    try {
      expect(await uninstallLog(["--dry-run"])).not.toContain("Stopped the host");
      expect(await pingHost()).not.toBeNull();
      expect(await uninstallLog([])).toContain(`Stopped the host (pid ${process.pid}); managers suspended`);
      await d.closed;
      expect(suspended).toBe(1);
      expect(await pingHost()).toBeNull();
    } finally {
      stopWait.isAlive = orig;
      await d.shutdown("test");
    }
  });

  test("with no host running, uninstall says nothing about it and leaves no stopped-by-owner mark", async () => {
    await install(resolveTarget("user"), await loadConfig());
    const text = await uninstallLog([]);
    expect(text).not.toContain("the host");
    expect(text).not.toContain("left running");
    expect(existsSync(hostStoppedPath())).toBe(false);
  });

  test("with no host running, chats left running are stopped, and it says so", async () => {
    await install(resolveTarget("user"), await loadConfig());
    const saved = stopDeps.reapLeft;
    stopDeps.reapLeft = async () => ["m1", "m2"];
    try {
      expect(await uninstallLog([])).toContain("Stopped 2 chats left running");
    } finally {
      stopDeps.reapLeft = saved;
    }
    expect(existsSync(hostStoppedPath())).toBe(false);
  });
});
