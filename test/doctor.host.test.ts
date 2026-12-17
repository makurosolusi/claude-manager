import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { home } from "../src/app.paths.ts";
import { CLAUDE_BIN_ENV, resolveClaudeBin } from "../src/claude/claude.bin.ts";
import { checkHost } from "../src/commands/doctor.host.ts";
import type { Config } from "../src/config/config.store.ts";
import { ensureHostDir, hostDir, hostPidPath, hostSockPath } from "../src/host/host.paths.ts";
import { saveState } from "../src/host/host.state.ts";
import { serveHost } from "../src/host/host.socket.ts";
import { vaultDir } from "../src/host/vault.ts";
import { devicesPath, pair, pairCode } from "../src/server/devices.store.ts";
import { useTempHome } from "./test.home.ts";
import { posixOnly } from "./test.platform.ts";

const ID = "aaaaaaaa-0000-4000-8000-000000000001"; // test-only
const LOCAL = {} as Config;
const LAN = { dashboardHost: "0.0.0.0" } as unknown as Config;

useTempHome();
const stops: Array<() => void> = [];
afterEach(() => stops.splice(0).forEach((s) => s()));
// The claude "this shell finds" is a stub in the temp HOME, so the result does not depend on the machine having claude.
const envBefore = process.env[CLAUDE_BIN_ENV];
beforeEach(() => {
  const stub = join(home(), "bin", "claude");
  mkdirSync(join(stub, ".."), { recursive: true });
  writeFileSync(stub, "#!/bin/sh\n");
  chmodSync(stub, 0o755);
  process.env[CLAUDE_BIN_ENV] = stub;
});
afterEach(() => {
  if (envBefore === undefined) delete process.env[CLAUDE_BIN_ENV];
  else process.env[CLAUDE_BIN_ENV] = envBefore;
});

const labels = async (config: Config, _policy?: boolean) => (await checkHost(config)).map((c) => `${c.ok === true ? "ok" : c.ok === "warn" ? "warn" : "FAIL"} ${c.label}`);
const withManager = () => saveState({ version: 1, managers: [{ id: ID } as never], pins: {} });
/** The host runs the claude this shell finds (`claudePath` overrides it, as for a service with another PATH). */
const serve = (managers = 0, claudePath = resolveClaudeBin(true).path) => {
  const status = { path: claudePath, version: "2.1.339", error: null, checkedAt: "t", method: null, rule: null, floor: "2.1.332", installs: [] };
  const server = serveHost({ handlers: { ping: () => ({ pid: 4242, startedAt: "t", uptimeMs: 0, managers, version: "x" }), "claude.status": () => status }, log: () => {} });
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

  test("a host that runs another claude than this shell finds is a warning with the fix", async () => {
    serve(0, "/opt/stale/bin/claude"); // test-only path
    const out = await labels(LOCAL, false);
    expect(out[1]).toStartWith("warn chats run /opt/stale/bin/claude (2.1.339), but this shell finds ");
    expect(out[1]).toContain("claude-manager config set claudePath");
  });

  posixOnly("file modes").test("a socket that is not 0600 and a dir that is not 0700 FAIL", async () => {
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
    expect(out.find((l) => l.startsWith("warn"))).toContain(`stale host.pid (pid ${dead} is gone); starting the host cleans it up. Fix: run "claude-manager host start"`);
    writeFileSync(hostPidPath(), `${process.pid}\n`);
    expect((await labels(LOCAL, false)).some((l) => l.startsWith("warn"))).toBe(false);
  });

  test("vault size is info once managers exist", async () => {
    withManager();
    mkdirSync(vaultDir(), { recursive: true });
    writeFileSync(join(vaultDir(), `${ID}.jsonl`), "x".repeat(1024 * 1024));
    expect(await labels(LOCAL, true)).toContain("ok vault: 1 session, 1.0 MiB");
  });

  test("a corrupt state.json is a FAIL with the fix, never a throw", async () => {
    ensureHostDir();
    writeFileSync(join(hostDir(), "state.json"), "{nope");
    const out = await labels(LOCAL, true);
    const fail = out.find((l) => l.startsWith("FAIL"));
    expect(fail).toStartWith("FAIL host state is corrupt: the host renames it to state.json.corrupt-<ts> on next start (");
    expect(fail).toEndWith('Fix: run "claude-manager host start"');
  });

  test("any other failure inside the section is a FAIL line, not a throw", async () => {
    withManager();
    writeFileSync(devicesPath(), "{broken");
    const out = await labels(LAN, true);
    expect(out).toHaveLength(1);
    expect(out[0]).toStartWith("FAIL host check failed:");
  });

  test("no managers: the missing policy is not mentioned here", async () => {
    expect((await labels(LAN, false)).some((l) => l.includes("policy guard") || l.includes("devices pair"))).toBe(false);
  });

  test("a public bind without a proxy name warns about plain http; a proxy name, a private or a loopback bind do not", async () => {
    const cfg = (dashboardHost: string, allowedHosts: string[] = []) => ({ dashboardHost, allowedHosts }) as unknown as Config;
    const warn = (await labels(cfg("203.0.113.9"), false)).find((l) => l.includes("public address")); // test-only: documentation range
    expect(warn).toStartWith("warn dashboard is bound to public address 203.0.113.9 over plain http");
    expect(warn).toContain("Caddy");
    for (const c of [cfg("203.0.113.9", ["dash.example.com"]), cfg("192.168.1.20"), cfg("100.101.102.103"), cfg("127.0.0.1"), LOCAL]) {
      expect((await labels(c, false)).some((l) => l.includes("public address"))).toBe(false);
    }
  });

  test("a LAN bind with no paired device hints devices pair; a paired device silences it; loopback never hints", async () => {
    withManager();
    expect(await labels(LAN, true)).toContain('ok dashboard binds 0.0.0.0 but no phone is paired; to pair one, run "claude-manager devices pair"');
    expect((await labels(LOCAL, true)).some((l) => l.includes("devices pair"))).toBe(false);
    await pair((await pairCode()).code, "phone", "10.0.0.2");
    expect((await labels(LAN, true)).some((l) => l.includes("devices pair"))).toBe(false);
  });
});
