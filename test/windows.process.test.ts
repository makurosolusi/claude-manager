import { beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { managedClaudeMd } from "../src/claude/memory.read.ts";
import { isOurLeftover, reapOrphans, rebuildFromOwned } from "../src/host/crash.recovery.ts";
import { mcpConfigPath } from "../src/host/manager.spawn.ts";
import { isHostProcess } from "../src/host/host.ensure.ts";
import { hostSockPath, WIN_SOCK_PATH_MAX } from "../src/host/host.paths.ts";
import { gitMissingGuidance } from "../src/host/shadow.git.ts";
import { listWinProcs, parseWinProcs, resetWinProcCache, WIN_PROC_ARGV, WIN_PROC_CACHE_MS, winProcess, winProcs } from "../src/machine/process.list.win.ts";
import { cwdsOf } from "../src/managers/live.claudes.scan.ts";
import { unsupportedMessage } from "../src/service/service.manager.ts";
import { useTempHome } from "./test.home.ts";
import { sleepArgv } from "./test.platform.ts";

// The Windows process table and the host's use of it, run on any OS with a fake PowerShell.

const home = useTempHome();
beforeEach(resetWinProcCache);
const ok = (stdout: string) => () => ({ exitCode: 0, stdout, stderr: "" });
const HOST_CMD = `"C:\\Users\\o\\AppData\\Local\\Programs\\claude-manager\\claude-manager.exe" host serve`; // test-only

describe("Win32_Process JSON", () => {
  test("an array, a single object (one match) and empty output (no match)", () => {
    const two = JSON.stringify([{ ProcessId: 10, ParentProcessId: 4, CommandLine: "a b", Created: 1700000000000 }, { ProcessId: 4, ParentProcessId: 0, CommandLine: null, Created: null }]);
    expect(parseWinProcs(two)).toEqual([{ pid: 10, ppid: 4, command: "a b", createdMs: 1700000000000 }, { pid: 4, ppid: 0, command: "", createdMs: null }]);
    expect(parseWinProcs(JSON.stringify({ ProcessId: 7, ParentProcessId: 1, CommandLine: "x" }))).toEqual([{ pid: 7, ppid: 1, command: "x", createdMs: null }]);
    expect(parseWinProcs("  \r\n")).toEqual([]);
  });

  test("garbage throws with context instead of reading as no processes", () => {
    expect(() => parseWinProcs("Get-CimInstance : Access denied")).toThrow(/not JSON/);
  });

  test("one PowerShell run lists every process with its creation time in epoch ms", () => {
    expect(WIN_PROC_ARGV[0]).toBe("powershell.exe");
    expect(WIN_PROC_ARGV.at(-1)).toContain("ToUnixTimeMilliseconds");
    expect(WIN_PROC_ARGV.at(-1)).not.toContain("-Filter");
  });

  test("a failed PowerShell run throws with its exit code and stderr", () => {
    expect(() => listWinProcs(() => ({ exitCode: 1, stdout: "", stderr: "boom" }))).toThrow(/exited 1: boom/);
    expect(winProcess(9, { run: ok("") })).toBeNull();
  });

  test("one listing answers every pid asked within the cache time; fresh and an older listing run PowerShell again", () => {
    let runs = 0;
    const run = () => (runs++, { exitCode: 0, stdout: JSON.stringify([{ ProcessId: 1, ParentProcessId: 0, CommandLine: "a" }, { ProcessId: 2, ParentProcessId: 1, CommandLine: "b" }]), stderr: "" });
    winProcs({ run, now: 1000 });
    expect(winProcs({ run, now: 1000 + WIN_PROC_CACHE_MS - 1 }).map((p) => p.command)).toEqual(["a", "b"]);
    expect(runs).toBe(1);
    winProcs({ run, now: 1000 + WIN_PROC_CACHE_MS });
    winProcs({ run, now: 1000 + WIN_PROC_CACHE_MS, fresh: true });
    expect(runs).toBe(3);
  });
});

describe("host files on Windows", () => {
  test("isHostProcess: true for the host's command line, false for another program or a gone pid", () => {
    expect(isHostProcess(5000, "win32", ok(JSON.stringify({ ProcessId: 5000, ParentProcessId: 1, CommandLine: HOST_CMD })))).toBe(true);
    expect(isHostProcess(5000, "win32", ok(JSON.stringify({ ProcessId: 5000, ParentProcessId: 1, CommandLine: "notepad.exe" })))).toBe(false);
    expect(isHostProcess(5000, "win32", ok(""))).toBe(false);
  });

  test("isHostProcess: an unreadable process table counts as the host, so cleanStale never deletes a live host's pid or socket", () => {
    expect(isHostProcess(5000, "win32", () => ({ exitCode: 1, stdout: "", stderr: "WMI down" }))).toBe(true);
    expect(isHostProcess(5000, "win32", () => { throw new Error("powershell.exe: ENOENT"); })).toBe(true);
  });

  test("isHostProcess: a live pid whose command line Windows hides (empty or null) counts as the host", () => {
    expect(isHostProcess(5000, "win32", ok(JSON.stringify({ ProcessId: 5000, ParentProcessId: 1, CommandLine: null })))).toBe(true);
    expect(isHostProcess(5000, "win32", ok(JSON.stringify({ ProcessId: 5000, ParentProcessId: 1, CommandLine: "" })))).toBe(true);
  });

  test("isHostProcess lists afresh, never from an older shared listing that predates the host", () => {
    winProcs({ run: ok(JSON.stringify({ ProcessId: 1, ParentProcessId: 0, CommandLine: "x" })) }); // cached, no host in it
    expect(isHostProcess(5000, "win32", ok(JSON.stringify({ ProcessId: 5000, ParentProcessId: 1, CommandLine: HOST_CMD })))).toBe(true);
  });

  test("a long host dir moves the socket to the per-user temp folder under a short, stable name", () => {
    const env = { LOCALAPPDATA: "C:\\Users\\o\\AppData\\Local" }; // test-only
    const short = "C:\\Users\\o\\.claude-manager\\host";
    expect(hostSockPath("win32", short, env)).toBe(`${short}${process.platform === "win32" ? "\\" : "/"}host.sock`);
    const long = `C:\\Users\\${"x".repeat(90)}\\.claude-manager\\host`;
    const moved = hostSockPath("win32", long, env);
    expect(moved).toMatch(/^C:\\Users\\o\\AppData\\Local\\Temp\\cm-[0-9a-f]{12}\.sock$/);
    expect(Buffer.byteLength(moved)).toBeLessThanOrEqual(WIN_SOCK_PATH_MAX);
    expect(hostSockPath("win32", long, env)).toBe(moved);
    expect(hostSockPath("darwin", long, env)).toBe(join(long, "host.sock")); // Unix unchanged
  });
});

describe("crash recovery on Windows", () => {
  test("a leftover child counts when its parent pid no longer exists (Windows does not reparent to init)", () => {
    const dir = join(home.home, "t");
    mkdirSync(dir, { recursive: true });
    for (const id of ["a", "b"]) writeFileSync(join(dir, `${id}.jsonl`), `${JSON.stringify({ type: "user", cwd: "C:\\work" })}\n`);
    const ours = (id: string) => `claude.exe --resume ${id} --mcp-config ${mcpConfigPath(id)}`; // a bare name: isClaude reads paths with the runtime path rules
    const before = Date.now() - process.uptime() * 1000 - 60_000; // started before this host (test) process: test-only
    const scan = () => [
      { pid: 101, ppid: 9999, command: ours("a"), createdMs: before }, // its host 9999 is gone
      { pid: 102, ppid: 9998, command: "claude.exe --resume b", createdMs: before }, // parent gone, but no marker: the owner's own
      { pid: 103, ppid: 300, command: ours("c"), createdMs: before }, // its parent 300 still lives
      { pid: 104, ppid: 9997, command: ours("d"), createdMs: null }, // no creation time: never ours
      { pid: 300, ppid: 1, command: "pwsh.exe", createdMs: before },
    ];
    for (const id of ["c", "d"]) writeFileSync(join(dir, `${id}.jsonl`), `${JSON.stringify({ type: "user", cwd: "C:\\work" })}\n`);
    const recs = rebuildFromOwned({ now: new Date(0), log: () => undefined, owned: () => ({ a: 1, b: 1, c: 1, d: 1 }), find: (id) => join(dir, `${id}.jsonl`), scan, platform: "win32" });
    expect(recs.map((r) => [r.id, r.pid])).toEqual([["a", 101], ["b", null], ["c", null], ["d", null]]);
  });

  test("isOurLeftover: our --mcp-config marker, created before this host and not before its manager record", () => {
    const cmd = `claude.exe --resume a --mcp-config ${mcpConfigPath("a")}`;
    const host = 10_000;
    expect(isOurLeftover({ command: cmd, createdMs: 5000 }, "a", 4000, host)).toBe(true);
    expect(isOurLeftover({ command: cmd, createdMs: 5000 }, "a", 6000, host)).toBe(false); // older than its manager: a reused pid
    expect(isOurLeftover({ command: cmd, createdMs: 11_000 }, "a", null, host)).toBe(false); // started after this host
    expect(isOurLeftover({ command: "claude --resume a", createdMs: 5000 }, "a", null, host)).toBe(false); // the owner's terminal
    expect(isOurLeftover({ command: cmd, createdMs: null }, "a", null, host)).toBe(false);
  });

  test("the boot reap on Windows leaves an owner's claude --resume alone and kills only our marked child", async () => {
    const mine = Bun.spawn(sleepArgv(30)); // test-only stand-ins, both spawned here
    const owners = Bun.spawn(sleepArgv(30));
    const created = Date.now() - process.uptime() * 1000 - 60_000; // before this host (test) process started
    const rows = new Map([
      [mine.pid, { command: `claude.exe --resume m1 --mcp-config ${mcpConfigPath("m1")}`, createdMs: created }],
      [owners.pid, { command: "claude.exe --resume m2", createdMs: created }],
    ]);
    const records = [{ id: "m1", pid: mine.pid, createdAt: new Date(created - 1000).toISOString() }, { id: "m2", pid: owners.pid, createdAt: new Date(created - 1000).toISOString() }];
    const killed = reapOrphans(records, { log: () => undefined, waitMs: 500, platform: "win32", row: (pid) => rows.get(pid) ?? null });
    expect(killed).toEqual(["m1"]);
    await mine.exited;
    expect(owners.exitCode).toBeNull();
    owners.kill();
  });
});

describe("Windows degradations and texts", () => {
  test("live sessions: no lsof on Windows, so no cwds and no spawn", async () => {
    expect((await cwdsOf([1, 2], "win32")).size).toBe(0);
  });

  test("managed CLAUDE.md, git guidance and service message name the Windows way", () => {
    expect(managedClaudeMd("win32")).toBe("C:\\Program Files\\ClaudeCode\\CLAUDE.md");
    expect(managedClaudeMd("darwin")).toBe("/Library/Application Support/ClaudeCode/CLAUDE.md");
    expect(gitMissingGuidance("win32")).toContain("Install Git for Windows");
    expect(gitMissingGuidance("darwin")).toContain("xcode-select");
    expect(unsupportedMessage("win32")).toContain("claude-manager open --start");
    expect(unsupportedMessage("freebsd")).toContain("not supported on freebsd");
  });
});
