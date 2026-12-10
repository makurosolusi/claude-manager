import { describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { HostDownError } from "../src/host/host.client.ts";
import type { ManagerRecord } from "../src/host/host.types.ts";
import { sleepCommand } from "../src/commands/sleep.command.ts";
import { runningSessionLines, runningSessionNote } from "../src/commands/sleep.command.running.ts";
import { loadConfig } from "../src/config/config.store.ts";
import { install } from "../src/install/install.service.ts";
import { resolveTarget } from "../src/install/install.target.ts";
import { applyPolicy } from "../src/policy/policy.apply.ts";
import { setProtect } from "../src/policy/policy.service.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const rec = (o: Partial<ManagerRecord>): ManagerRecord => ({ id: "0123456789abcdef", cwd: "/proj/app", status: "waiting", ...o }) as ManagerRecord; // test-only
const same = (d: string) => d;

describe("sleep on: running sessions", () => {
  test("lists running managers of the sleep project with their mode; skips stopped and other projects", () => {
    const lines = runningSessionLines([
      rec({ name: "api", permissionMode: "default" }),
      rec({ id: "bbbbbbbbbbbb", cwd: "/proj", status: "working" }),
      rec({ id: "cccccccccccc", status: "suspended" }),
      rec({ id: "dddddddddddd", status: "exited" }),
      rec({ id: "eeeeeeeeeeee", cwd: "/other/app" }),
      rec({ id: "ffffffffffff", cwd: "/projx" }),
    ], "/proj", same);
    expect(lines[0]).toContain("2 manager sessions are already running");
    expect(lines.slice(1)).toEqual(["  api (01234567): default", "  proj (bbbbbbbb): preset default"]);
    expect(runningSessionLines([rec({ status: "exited" })], "/proj", same)).toEqual([]);
  });

  test("says nothing when the host is down, one warning line for any other failure", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(await runningSessionNote("/proj", () => Promise.reject(new HostDownError("no host")))).toEqual([]);
      expect(warn).not.toHaveBeenCalled();
      expect(await runningSessionNote("/proj", () => Promise.reject(new Error("boom")))).toEqual([]);
      expect(String(warn.mock.calls[0]![0])).toContain("boom");
    } finally {
      warn.mockRestore();
    }
  });

  test("the command prints nothing about sessions when no host is running (temp HOME), protection on or off", async () => {
    const dir = join(ctx.home, "repo");
    mkdirSync(join(dir, ".git"), { recursive: true });
    await install(resolveTarget("user"), await loadConfig());
    for (const mode of ["ask", "off"] as const) {
      await applyPolicy((c) => setProtect(c, mode));
      const log = spyOn(console, "log").mockImplementation(() => {});
      try {
        const until = new Date(Date.now() + 2 * 3_600_000).toISOString();
        expect(await sleepCommand.run(["on", "--until", until, "--project", realpathSync(dir), "--yes", "--dev-hook"])).toBe(0);
        expect(log.mock.calls.map((c) => String(c[0])).join("\n")).not.toContain("permission mode they started with");
      } finally {
        log.mockRestore();
      }
      await sleepCommand.run(["off"]);
    }
  });
});
