import { beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { CliError } from "../src/cli.error.ts";
import { HostDownError } from "../src/host/host.client.ts";
import { runDaemon } from "../src/host/host.daemon.ts";
import { ensureHost } from "../src/host/host.ensure.ts";
import { hostPidPath } from "../src/host/host.paths.ts";
import { readStarts } from "../src/host/host.state.ts";
import { useTempHome } from "./test.home.ts";
import { posixOnly } from "./test.platform.ts";

const ctx = useTempHome();
// A home whose host.sock cannot be bound (sockaddr_un is 104 bytes): the host must fail before it spawns or wires anything.
beforeEach(() => { process.env.CLAUDE_MANAGER_HOME = join(ctx.home, "x".repeat(100)); });
// Windows moves a too-long socket path into %TEMP% instead (hostSockPath, windows.process.test.ts), so the host would start.
const posix = posixOnly("a too-long socket path is refused only on Unix");

posix.test("host serve refuses a too-long socket path before wiring anything (no idle process left behind)", async () => {
  const err = await runDaemon(() => { throw new Error("wired"); }).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(CliError);
  expect((err as CliError).message).toContain("host socket path is too long");
  expect(existsSync(hostPidPath())).toBe(false);
});

posix.test("ensureHost with allowStart throws without spawning, so a retry loop cannot pile up dead hosts", async () => {
  for (let i = 0; i < 3; i++) {
    const err = await ensureHost({ allowStart: true }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HostDownError);
    expect((err as Error).message).toContain("host socket path is too long");
  }
  expect(readStarts()).toEqual([]);
});
