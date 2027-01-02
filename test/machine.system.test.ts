import { beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";
import {
  diskLabel, getSystem, groupDisks, resetSystemCache, SYSTEM_CACHE_MS, type Runner,
} from "../src/machine/system.stats.ts";
import { parseDarwinPressure, parseDf, parseMeminfo, parsePressure, parseSwapUsage, parseVmStat } from "../src/machine/system.parse.ts";
import { useTempHome } from "./test.home.ts";

const VM_STAT = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                               1000.
Pages active:                             5000.
Pages inactive:                           2000.
Pages speculative:                         500.
Pages purgeable:                           250.
`;
const MEMINFO = "MemTotal:       16000000 kB\nMemAvailable:    8000000 kB\nSwapTotal:       2000000 kB\nSwapFree:        1500000 kB\n";
const DF = "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/disk3s5 1000 400 600 40% /System/Volumes/Data\n";

const useHome = useTempHome();
beforeEach(() => resetSystemCache());

/** Answers each tool by its first word, or fails when the table lacks it. */
const fakeRun = (table: Record<string, string>): Runner => async (argv) => {
  const out = table[argv[0]!];
  if (out === undefined) throw new Error(`${argv[0]} not found`);
  return out;
};
const DARWIN_TABLE = { vm_stat: VM_STAT, sysctl: "1\n" };

describe("parsers", () => {
  test("vm_stat: free + inactive + speculative + purgeable pages times the page size", () => {
    expect(parseVmStat(VM_STAT)).toBe((1000 + 2000 + 500 + 250) * 16384);
    expect(parseVmStat("garbage")).toBeNull();
  });
  test("vm.swapusage units", () => {
    expect(parseSwapUsage("total = 2048.00M  used = 1024.50M  free = 1023.50M  (encrypted)")).toEqual({ totalBytes: 2048 * 1024 ** 2, usedBytes: 1024.5 * 1024 ** 2 });
    expect(parseSwapUsage("total = 1.50G  used = 0.00M  free = 1.50G")?.totalBytes).toBe(1.5 * 1024 ** 3);
    expect(parseSwapUsage("nope")).toBeNull();
  });
  test("darwin pressure levels 1/2/4", () => {
    expect(["1\n", "2", "4", "3", ""].map(parseDarwinPressure)).toEqual(["normal", "warning", "critical", "unknown", "unknown"]);
  });
  test("meminfo", () => {
    expect(parseMeminfo(MEMINFO)).toEqual({ availableBytes: 8_000_000 * 1024, swapTotalBytes: 2_000_000 * 1024, swapFreeBytes: 1_500_000 * 1024 });
    expect(parseMeminfo("MemTotal: 1 kB\n").availableBytes).toBeNull();
  });
  test("pressure thresholds: avg10 >=10 warning, >=40 critical, missing unknown", () => {
    const psi = (v: string) => `some avg10=${v} avg60=0.00 avg300=0.00 total=1\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=1\n`;
    expect([psi("9.99"), psi("10.00"), psi("39.99"), psi("40.00")].map(parsePressure)).toEqual(["normal", "warning", "warning", "critical"]);
    expect([parsePressure(null), parsePressure("junk")]).toEqual(["unknown", "unknown"]);
  });
  test("df -kP row to bytes, mount may contain spaces", () => {
    expect(parseDf(DF)).toEqual({ mount: "/System/Volumes/Data", totalBytes: 1000 * 1024, freeBytes: 600 * 1024 });
    expect(parseDf("/dev/x 1 2 3 4% /Volumes/My Disk\n")?.mount).toBe("/Volumes/My Disk");
    expect(parseDf("short row")).toBeNull();
  });
});

describe("groupDisks", () => {
  test("roots on one volume share a row; the label is the shortest path", () => {
    const s = (root: "home" | "claude" | "temp", path: string, key: string) => ({ root, path, key, totalBytes: 100, freeBytes: 40 });
    const out = groupDisks([s("home", "/h", "a"), s("claude", "/h/.claude", "a"), s("temp", "/t", "b")]);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ mount: "h", roots: ["home", "claude"], totalBytes: 100, freeBytes: 40 });
    expect(out[1]!.roots).toEqual(["temp"]);
  });
  test("a label is never an absolute path: ~ under HOME, / for the root volume, else the basename", () => {
    expect(diskLabel(useHome.home)).toBe("~");
    expect(diskLabel(join(useHome.home, ".claude"))).toBe(join("~", ".claude"));
    expect(diskLabel("/var/folders/ab/xyz/T")).toBe("T");
    expect(diskLabel("/Volumes/My Disk")).toBe("My Disk");
    expect(diskLabel("/")).toBe("/");
    const s = (path: string, mount?: string) => ({ root: "temp" as const, path, key: path, totalBytes: 1, freeBytes: 1, ...(mount ? { mount } : {}) });
    const labels = groupDisks([s("/var/folders/ab/xyz/T"), s("/private/tmp", "/System/Volumes/Data")]).map((d) => d.mount);
    expect(labels).toEqual(["T", "Data"]);
    const shared = groupDisks([{ ...s("/var/folders/ab/xyz/T"), key: "v" }, { ...s(join(useHome.home, ".claude")), key: "v" }]);
    expect(shared[0]!.mount).toBe(join("~", ".claude")); // a ~ path beats a shorter temp basename
  });
});

describe("getSystem", () => {
  test("darwin: memory, pressure and swap from the injected tools; real statfs groups temp dirs on one volume", async () => {
    const run = fakeRun({ ...DARWIN_TABLE, sysctl: "2\n" });
    const view = await getSystem({ platform: "darwin", run: async (a) => (a[2] === "vm.swapusage" ? "total = 10.00M  used = 4.00M  free = 6.00M" : run(a)) });
    expect(view.platform).toBe("darwin");
    expect(view.mem.availableBytes).toBe(3750 * 16384);
    expect(view.mem.pressure).toBe("warning");
    expect(view.mem.swapUsedBytes).toBe(4 * 1024 ** 2);
    expect(view.mem.swapTotalBytes).toBe(10 * 1024 ** 2);
    expect(view.errors).toEqual([]);
    expect(view.disks.length).toBeGreaterThan(0);
    for (const d of view.disks) {
      expect(d.totalBytes).toBeGreaterThan(0);
      expect(d.mount === "/" || !d.mount.startsWith("/")).toBe(true); // ~ display path or a basename, never absolute
    }
    expect(view.disks.flatMap((d) => d.roots).sort()).toEqual(["claude", "claude-manager", "home", "temp"]);
  });

  test("linux: /proc files are read, a missing pressure file is unknown", async () => {
    const readText = async (p: string) => {
      if (p === "/proc/meminfo") return MEMINFO;
      throw new Error("ENOENT");
    };
    const view = await getSystem({ platform: "linux", run: fakeRun({}), readText });
    expect(view.platform).toBe("linux");
    expect(view.mem.availableBytes).toBe(8_000_000 * 1024);
    expect(view.mem.swapUsedBytes).toBe(500_000 * 1024);
    expect(view.mem.pressure).toBe("unknown");
  });

  test("statfs failure falls back to df and groups by its mount", async () => {
    const run: Runner = async (a) => {
      if (a[0] === "df") return DF;
      return fakeRun(DARWIN_TABLE)(a);
    };
    const view = await getSystem({ platform: "darwin", run, statfs: async () => { throw new Error("statfs boom"); } });
    expect(view.errors).toEqual([]);
    expect(view.disks).toHaveLength(1);
    expect(view.disks[0]).toMatchObject({ mount: "Data", totalBytes: 1000 * 1024, freeBytes: 600 * 1024 });
    expect(view.disks[0]!.roots).toHaveLength(4);
  });

  test("every failure is collected in errors[]; nothing throws", async () => {
    const view = await getSystem({ platform: "darwin", run: fakeRun({}), statfs: async () => { throw new Error("statfs boom"); } });
    expect(view.mem.pressure).toBe("unknown");
    expect(view.mem.availableBytes).toBeNull(); // unreadable is null, never a made-up 0
    expect(view.disks).toEqual([]);
    expect(view.errors.some((e) => e.startsWith("vm_stat:"))).toBe(true);
    expect(view.errors.some((e) => e.startsWith("sysctl pressure:"))).toBe(true);
    expect(view.errors.filter((e) => e.startsWith("disk ")).length).toBe(4);
  });

  test("other platforms report platform other and no memory source", async () => {
    const view = await getSystem({ platform: "freebsd", run: fakeRun({}), cpu: async () => 37 });
    expect(view.cpuPct).toBe(37);
    expect(view.platform).toBe("other");
    expect(view.cpus).toBeGreaterThan(0);
    expect(view.load).toHaveLength(3);
  });

  test("a second call within 2 s returns the cached view; after 2 s it samples again", async () => {
    let t = 1_000_000;
    let calls = 0;
    const run: Runner = async (a) => { calls++; return fakeRun(DARWIN_TABLE)(a); };
    const a = await getSystem({ now: () => t, platform: "darwin", run });
    const after = calls;
    expect(await getSystem({ now: () => t + 1999, platform: "darwin", run })).toBe(a);
    expect(calls).toBe(after);
    t += 2000;
    const c = await getSystem({ now: () => t, platform: "darwin", run });
    expect(c).not.toBe(a);
    expect(c.sampledAt).toBe(new Date(t).toISOString());
  });
});

describe("getSystem hardening", () => {
  test("concurrent callers share one in-flight sample, even once 2 s have passed", async () => {
    let t = 1_000_000;
    let calls = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const run: Runner = async (a) => { calls++; await gate; return fakeRun(DARWIN_TABLE)(a); };
    const first = getSystem({ now: () => t, platform: "darwin", run });
    t += SYSTEM_CACHE_MS + 500; // the slow sample is older than the cache window but still running
    const second = getSystem({ now: () => t, platform: "darwin", run });
    expect(second).toBe(first);
    release();
    await Promise.all([first, second]);
    expect(calls).toBe(3); // vm_stat plus two sysctl calls, once
  });

  test("unreadable memory is null: vm_stat failing, and Linux without MemAvailable", async () => {
    const darwin = await getSystem({ platform: "darwin", run: fakeRun({ sysctl: "1\n" }) });
    expect(darwin.mem.availableBytes).toBeNull();
    resetSystemCache();
    const noAvail = async (p: string) => { if (p === "/proc/meminfo") return "MemTotal: 1000 kB\n"; throw new Error("ENOENT"); };
    expect((await getSystem({ platform: "linux", run: fakeRun({}), readText: noAvail })).mem.availableBytes).toBeNull();
  });

  test("errors[] never carries the home path", async () => {
    const view = await getSystem({
      platform: "darwin",
      run: async () => { throw new Error(`cannot open ${useHome.home}/.claude/x`); },
      statfs: async () => { throw new Error(`ENOENT ${useHome.home}/.claude`); },
    });
    expect(view.errors.length).toBeGreaterThan(0);
    expect(view.errors.some((e) => e.includes(useHome.home))).toBe(false);
    expect(view.errors.some((e) => e.includes("~/.claude"))).toBe(true);
  });

  test("the df fallback asks about the nearest existing parent, not the missing root", async () => {
    process.env.CLAUDE_MANAGER_HOME = `${useHome.home}/missing/deeper`;
    const asked: string[] = [];
    const run: Runner = async (a) => {
      if (a[0] !== "df") return fakeRun(DARWIN_TABLE)(a);
      asked.push(a[2]!);
      return DF;
    };
    await getSystem({ platform: "darwin", run, statfs: async () => { throw new Error("statfs boom"); } });
    expect(asked).toHaveLength(4);
    expect(asked.some((p) => p.includes("missing") || p.includes(".claude"))).toBe(false);
    expect(asked).toContain(useHome.home);
  });
});
