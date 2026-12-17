import { describe, expect, test } from "bun:test";
import { checkPs } from "../src/commands/doctor.proc.ts";
import { type ProcEnv, procListing, processCommandOf, processStartOf, psMissing } from "../src/system/proc.info.ts";

/** test-only: a Linux host without `ps` and a fake /proc. */
const files: Record<string, string> = {
  "/proc/42/cmdline": "/usr/bin/claude\0--resume\0abc\0",
  "/proc/42/stat": "42 (claude code) S 7 42 42 0 -1 4194560 100 0 0 0 1 1 0 0 20 0 1 0 12345 1000 100 18446744073709551615",
  "/proc/7/cmdline": "bash\0",
  "/proc/7/stat": "7 (bash) S 1 7 7 0 -1 4194560 1 0 0 0 0 0 0 0 20 0 1 0 500 1000 100 18446744073709551615",
  "/proc/2/cmdline": "",
  "/proc/2/stat": "2 (kthreadd) S 0 0 0 0 -1 2129984 0 0 0 0 0 0 0 0 20 0 1 0 1 0 0 18446744073709551615",
  "/proc/stat": "cpu 1 2 3\nbtime 1700000000\nprocesses 99\n",
};
const noPs: ProcEnv = {
  platform: "linux",
  hasPs: () => false,
  read: (p) => files[p] ?? null,
  readDir: () => ["2", "7", "42", "self", "gone"],
};

describe("proc.info without ps", () => {
  test("psMissing is true only on Linux without ps", () => {
    expect(psMissing(noPs)).toBe(true);
    expect(psMissing({ ...noPs, hasPs: () => true })).toBe(false);
    expect(psMissing({ ...noPs, platform: "darwin" })).toBe(false);
  });

  test("the command line of a pid comes from /proc/<pid>/cmdline", () => {
    expect(processCommandOf(42, noPs)).toBe("/usr/bin/claude --resume abc");
  });

  test("a gone pid and a kernel thread have no command", () => {
    expect(processCommandOf(999, noPs)).toBeNull();
    expect(processCommandOf(2, noPs)).toBeNull();
  });

  test("the start time is boot time plus the stat start ticks, in whole seconds", () => {
    expect(processStartOf(42, noPs)).toBe((1_700_000_000 + 123) * 1000);
    expect(processStartOf(999, noPs)).toBeNull();
    expect(processStartOf(42, { ...noPs, read: (p) => (p === "/proc/stat" ? null : files[p] ?? null) })).toBeNull();
  });

  test("the listing has pid, ppid and command; kernel threads and non-pid entries are skipped", () => {
    expect(procListing(noPs)).toEqual([
      { pid: 7, ppid: 1, command: "bash" },
      { pid: 42, ppid: 7, command: "/usr/bin/claude --resume abc" },
    ]);
  });
});

describe("doctor ps check", () => {
  test("warns, not fails, with the install hint when ps is missing", () => {
    const [c] = checkPs(noPs);
    expect(c!.ok).toBe("warn");
    expect(c!.label).toContain("ps not found; using /proc");
    expect(c!.label).toContain("sudo apt install procps");
  });

  test("says nothing when ps exists", () => {
    expect(checkPs({ ...noPs, hasPs: () => true })).toEqual([]);
  });
});
