import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { managedClaudeMd } from "../src/claude/memory.read.ts";
import { rebuildFromOwned } from "../src/host/crash.recovery.ts";
import { isHostProcess } from "../src/host/host.ensure.ts";
import { hostSockPath, WIN_SOCK_PATH_MAX } from "../src/host/host.paths.ts";
import { gitMissingGuidance } from "../src/host/shadow.git.ts";
import { listWinProcs, parseWinProcs, winProcArgv, winProcess } from "../src/machine/process.list.win.ts";
import { cwdsOf } from "../src/managers/live.claudes.scan.ts";
import { unsupportedMessage } from "../src/service/service.manager.ts";
import { useTempHome } from "./test.home.ts";

// The Windows process table and the host's use of it, run on any OS with a fake PowerShell.

const home = useTempHome();
const ok = (stdout: string) => () => ({ exitCode: 0, stdout, stderr: "" });
const HOST_CMD = `"C:\\Users\\o\\AppData\\Local\\Programs\\claude-manager\\claude-manager.exe" host serve`; // test-only

describe("Win32_Process JSON", () => {
  test("an array, a single object (one match) and empty output (no match)", () => {
    const two = JSON.stringify([{ ProcessId: 10, ParentProcessId: 4, CommandLine: "a b" }, { ProcessId: 4, ParentProcessId: 0, CommandLine: null }]);
    expect(parseWinProcs(two)).toEqual([{ pid: 10, ppid: 4, command: "a b" }, { pid: 4, ppid: 0, command: "" }]);
    expect(parseWinProcs(JSON.stringify({ ProcessId: 7, ParentProcessId: 1, CommandLine: "x" }))).toEqual([{ pid: 7, ppid: 1, command: "x" }]);
    expect(parseWinProcs("  \r\n")).toEqual([]);
  });

  test("garbage throws with context instead of reading as no processes", () => {
    expect(() => parseWinProcs("Get-CimInstance : Access denied")).toThrow(/not JSON/);
  });

  test("argv filters by a validated pid; a bad pid never reaches the script", () => {
    expect(winProcArgv(42).at(-1)).toContain("-Filter 'ProcessId=42'");
    expect(winProcArgv().at(-1)).not.toContain("-Filter");
    expect(winProcArgv()[0]).toBe("powershell.exe");
    expect(() => winProcArgv(Number("1; rm") as number)).toThrow(/invalid pid/);
  });

  test("a failed PowerShell run throws with its exit code and stderr", () => {
    expect(() => listWinProcs(undefined, () => ({ exitCode: 1, stdout: "", stderr: "boom" }))).toThrow(/exited 1: boom/);
    expect(winProcess(9, ok(""))).toBeNull();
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
    const scan = () => [
      { pid: 101, ppid: 9999, command: "claude.exe --resume a" }, // its host 9999 is gone (a bare name: isClaude reads paths with the runtime path rules)
      { pid: 102, ppid: 300, command: "claude.exe --resume b" }, // the owner's terminal 300 lives
      { pid: 300, ppid: 1, command: "pwsh.exe" },
    ];
    const recs = rebuildFromOwned({ now: new Date(0), log: () => undefined, owned: () => ({ a: 1, b: 1 }), find: (id) => join(dir, `${id}.jsonl`), scan, platform: "win32" });
    expect(recs.map((r) => [r.id, r.pid])).toEqual([["a", 101], ["b", null]]);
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
