import { describe, expect, test } from "bun:test";
import { checkServer, meminfoBytes, type ServerDeps } from "../src/commands/doctor.machine.ts";
import { BYTES_PER_WORKER } from "../src/policy/worker.governor.ts";

const meminfo = (ramKb: number, swapKb: number) => `MemTotal:       ${ramKb} kB\nMemFree:  1 kB\nSwapTotal:      ${swapKb} kB\n`;
const GIB_KB = 1024 ** 2;
const base = (o: ServerDeps = {}): ServerDeps => ({
  platform: "linux", env: {}, exists: () => false, uid: () => 1000, meminfo: () => meminfo(8 * GIB_KB, 2 * GIB_KB), // test-only
  load: () => ({ availableBytes: 6 * 1024 ** 3, load1: 0.2, cores: 4 }), ...o,
});
const labels = (o?: ServerDeps) => checkServer(base(o)).map((c) => c.label);
const warns = (o?: ServerDeps) => checkServer(base(o)).filter((c) => c.ok === "warn").map((c) => c.label);

describe("doctor Server section", () => {
  test("not Linux: no section", () => {
    expect(checkServer(base({ platform: "darwin" }))).toEqual([]);
    expect(checkServer(base({ platform: "win32" }))).toEqual([]);
  });

  test("healthy headless ssh server: kind line, RAM, swap, worker cap, no warnings", () => {
    const cs = checkServer(base({ env: { SSH_CONNECTION: "1.2.3.4 5 6.7.8.9 22" } }));
    expect(cs.every((c) => c.ok === true)).toBe(true);
    expect(cs.map((c) => c.label)).toEqual([
      "Linux server: headless, ssh session",
      "RAM 8.0 GiB",
      "swap 2.0 GiB",
      "worker cap now: 4 at once (6.0 GiB available, load 0.2, 4 cores)",
    ]);
  });

  test("a container and a desktop are named", () => {
    expect(labels({ exists: (p) => p === "/.dockerenv" })[0]).toBe("Linux server: headless, container");
    expect(labels({ env: { DISPLAY: ":0" } })[0]).toBe("Linux with a desktop session");
  });

  test("under 2 GiB of RAM warns", () => {
    const w = warns({ meminfo: () => meminfo(1 * GIB_KB, 1 * GIB_KB) });
    expect(w).toHaveLength(1);
    expect(w[0]).toContain("RAM is 1.0 GiB");
  });

  test("no swap and under 4 GiB warns with the sudo recipe; with 4 GiB or more it does not", () => {
    const w = warns({ meminfo: () => meminfo(3 * GIB_KB, 0) });
    expect(w).toHaveLength(1);
    expect(w[0]).toMatch(/no swap.*fallocate.*mkswap.*swapon/);
    expect(warns({ meminfo: () => meminfo(4 * GIB_KB, 0) })).toEqual([]);
  });

  test("root warns; a normal user does not", () => {
    expect(warns({ uid: () => 0 })[0]).toContain("running as root");
    expect(warns({ uid: () => 1000 })).toEqual([]);
  });

  test("the worker cap follows the machine", () => {
    expect(labels({ load: () => ({ availableBytes: BYTES_PER_WORKER, load1: 0, cores: 4 }) }).at(-1)).toStartWith("worker cap now: 1 at once");
  });

  test("an unreadable /proc/meminfo skips the RAM and swap rows", () => {
    expect(labels({ meminfo: () => null })).toHaveLength(2);
  });

  test("meminfoBytes reads a field in kB", () => {
    expect(meminfoBytes("MemTotal:  2048 kB\n", "MemTotal")).toBe(2048 * 1024);
    expect(meminfoBytes("MemTotal:  2048 kB\n", "SwapTotal")).toBeNull();
  });
});
