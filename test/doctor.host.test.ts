import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { checkHost } from "../src/commands/doctor.host.ts";
import type { Config } from "../src/config/config.store.ts";
import { ensureHostDir, hostDir, hostPidPath, hostSockPath } from "../src/host/host.paths.ts";
import { saveState } from "../src/host/host.state.ts";
import { serveHost } from "../src/host/host.socket.ts";
import { vaultDir } from "../src/host/vault.ts";
import { pair, pairCode } from "../src/server/devices.store.ts";
import { useTempHome } from "./test.home.ts";

const ID = "aaaaaaaa-0000-4000-8000-000000000001"; // test-only
const LOCAL = {} as Config;
const LAN = { dashboardHost: "0.0.0.0" } as unknown as Config;

useTempHome();
const stops: Array<() => void> = [];
afterEach(() => stops.splice(0).forEach((s) => s()));

const labels = async (config: Config, policy: boolean) => (await checkHost(config, policy)).map((c) => `${c.ok === true ? "ok" : c.ok === "warn" ? "warn" : "FAIL"} ${c.label}`);
const withManager = () => saveState({ version: 1, managers: [{ id: ID } as never], pins: {} });
const serve = (managers = 0) => {
  const server = serveHost({ handlers: { ping: () => ({ pid: 4242, startedAt: "t", uptimeMs: 0, managers, version: "x" }) }, log: () => {} });
  stops.push(() => server.stop());
};

describe("doctor host section", () => {
  test("no managers: one info line when the host is down, nothing else", async () => {
    expect(await labels(LOCAL, false)).toEqual(["ok host not running (starts on demand with claude-manager run)"]);
  });

  test("host running is info with pid and manager count", async () => {
    serve(2);
    expect(await labels(LOCAL, false)).toEqual(["ok host running (pid 4242, 2 managers)"]);
  });

  test("a socket that is not 0600 and a dir that is not 0700 FAIL", async () => {
    serve();
    chmodSync(hostSockPath(), 0o644);
    chmodSync(hostDir(), 0o755);
    const out = await labels(LOCAL, false);
    expect(out.filter((l) => l.startsWith("FAIL"))).toHaveLength(2);
    expect(out.join("\n")).toContain("is mode 644, expected 600");
    expect(out.join("\n")).toContain("is mode 755, expected 700");
  });

  test("correct modes add no failure", async () => {
    serve();
    expect((await labels(LOCAL, false)).some((l) => l.startsWith("FAIL"))).toBe(false);
  });

  test("a stale host.pid warns with the fix; a live pid does not", async () => {
    ensureHostDir();
    const dead = Bun.spawnSync(["true"]).pid;
    writeFileSync(hostPidPath(), `${dead}\n`);
    const out = await labels(LOCAL, false);
    expect(out.find((l) => l.startsWith("warn"))).toContain(`stale host.pid (pid ${dead} is gone). Fix: claude-manager host start`);
    writeFileSync(hostPidPath(), `${process.pid}\n`);
    expect((await labels(LOCAL, false)).some((l) => l.startsWith("warn"))).toBe(false);
  });

  test("vault size is info once managers exist", async () => {
    withManager();
    mkdirSync(vaultDir(), { recursive: true });
    writeFileSync(join(vaultDir(), `${ID}.jsonl`), "x".repeat(1024 * 1024));
    expect(await labels(LOCAL, true)).toContain("ok vault: 1 session, 1.0 MiB");
  });

  test("managers without a policy hook warn that the double-writer guard is off", async () => {
    withManager();
    expect(await labels(LOCAL, false)).toContain("warn double-writer guard is off: run claude-manager policy apply");
    expect((await labels(LOCAL, true)).some((l) => l.includes("double-writer"))).toBe(false);
  });

  test("no managers: the missing policy is not mentioned here", async () => {
    expect((await labels(LAN, false)).some((l) => l.includes("double-writer") || l.includes("devices pair"))).toBe(false);
  });

  test("a LAN bind with no paired device hints devices pair; a paired device silences it; loopback never hints", async () => {
    withManager();
    expect(await labels(LAN, true)).toContain("ok dashboard binds 0.0.0.0 but no phone is paired: run claude-manager devices pair");
    expect((await labels(LOCAL, true)).some((l) => l.includes("devices pair"))).toBe(false);
    pair(pairCode().code, "phone", "10.0.0.2");
    expect((await labels(LAN, true)).some((l) => l.includes("devices pair"))).toBe(false);
  });
});
