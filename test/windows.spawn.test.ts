import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, win32 } from "node:path";
import { claudeKnownDirs, claudeNames, findClaudeBin } from "../src/claude/claude.bin.ts";
import { CHECK_TIMEOUT_EXIT, checkSpawn, runCheck } from "../src/host/job.runner.ts";
import { LAUNCH_SCRIPT, launchSpec } from "../src/machine/launch.win.ts";
import { hidden, ownGroup, signalGroup, signalGroupOnly, taskkillArgv } from "../src/machine/process.group.ts";
import { isWin, posixOnly } from "./test.platform.ts";

// Windows spawning, run on any OS by injecting `platform` and fakes: the Claude resolver, group kill, shell checks and
// spawn options. Runs on macOS and Linux; nothing here starts a Windows program.

const H = "C:\\Users\\owner"; // test-only
const WIN_ENV = { PATH: "C:\\Windows\\system32;C:\\tools", PATHEXT: ".COM;.EXE;.BAT;.CMD", LOCALAPPDATA: `${H}\\AppData\\Local`, APPDATA: `${H}\\AppData\\Roaming` }; // test-only

/** A fake filesystem holding exactly `files`; records every path probed. */
function fs(files: string[]) {
  const probed: string[] = [];
  return { probed, exists: (p: string) => (probed.push(p), files.includes(p)) };
}

describe("Claude resolver on Windows", () => {
  test("candidate names follow PATHEXT, in its order, lower-cased", () => {
    expect(claudeNames("win32", { PATHEXT: ".EXE;.CMD" })).toEqual(["claude.exe", "claude.cmd"]);
    expect(claudeNames("win32", {})).toEqual(["claude.com", "claude.exe", "claude.bat", "claude.cmd"]);
    expect(claudeNames("darwin", { PATHEXT: ".EXE" })).toEqual(["claude"]);
  });

  test("known folders: native installer, WinGet links, npm", () => {
    expect(claudeKnownDirs(WIN_ENV, H, "win32")).toEqual([`${H}\\.local\\bin`, `${H}\\AppData\\Local\\Microsoft\\WinGet\\Links`, `${H}\\AppData\\Roaming\\npm`]);
  });

  test("PATH is split on ';' and every PATHEXT name is probed per folder, then the known folders", () => {
    const f = fs([`${H}\\.local\\bin\\claude.exe`]);
    expect(findClaudeBin({ env: WIN_ENV, home: H, platform: "win32", exists: f.exists })).toEqual({ path: `${H}\\.local\\bin\\claude.exe`, source: "known", found: true });
    expect(f.probed.slice(0, 4)).toEqual(["C:\\Windows\\system32\\claude.com", "C:\\Windows\\system32\\claude.exe", "C:\\Windows\\system32\\claude.bat", "C:\\Windows\\system32\\claude.cmd"]);
    expect(f.probed[4]).toBe("C:\\tools\\claude.com");
  });

  test("an npm claude.cmd is swapped for the native claude.exe it launches", () => {
    const npm = `${H}\\AppData\\Roaming\\npm`;
    const exe = win32.join(npm, "node_modules", "@anthropic-ai", "claude-code", "bin", "claude.exe");
    const f = fs([`${npm}\\claude.cmd`, exe]);
    expect(findClaudeBin({ env: { ...WIN_ENV, PATH: npm }, home: H, platform: "win32", exists: f.exists })).toEqual({ path: exe, source: "path", found: true });
  });

  test("a claude.cmd with no native binary is refused with a fix hint, never returned", () => {
    const f = fs([`C:\\tools\\claude.cmd`]);
    const r = findClaudeBin({ env: WIN_ENV, home: H, platform: "win32", exists: f.exists });
    expect(r).toMatchObject({ path: "claude", source: null, found: false });
    expect(r.hint).toContain("C:\\tools\\claude.cmd");
    expect(r.hint).toContain("native installer");
  });

  test("a custom .cmd path stays the choice but is reported not found, with the hint", () => {
    const r = findClaudeBin({ claudePath: "D:\\x\\claude.cmd", env: WIN_ENV, home: H, platform: "win32", exists: () => true });
    expect(r).toMatchObject({ path: "D:\\x\\claude.cmd", source: "config", found: false });
    expect(r.hint).toContain(".cmd launcher");
  });

  test("a bare CLAUDE_MANAGER_CLAUDE_BIN gets the PATHEXT extensions on Windows", () => {
    const f = fs(["C:\\tools\\claude-beta.exe"]);
    const r = findClaudeBin({ env: { ...WIN_ENV, CLAUDE_MANAGER_CLAUDE_BIN: "claude-beta" }, home: H, platform: "win32", exists: f.exists });
    expect(r).toEqual({ path: "C:\\tools\\claude-beta.exe", source: "env", found: true });
    expect(f.probed).toContain("C:\\Windows\\system32\\claude-beta.cmd");
  });

  test("a quoted PATH folder is read without its quotes", () => {
    const f = fs(["C:\\Program Files\\Claude\\claude.exe"]);
    const env = { ...WIN_ENV, PATH: `"C:\\Program Files\\Claude";C:\\Windows` };
    expect(findClaudeBin({ env, home: H, platform: "win32", exists: f.exists })).toEqual({ path: "C:\\Program Files\\Claude\\claude.exe", source: "path", found: true });
  });

  test("CLAUDE_MANAGER_CLAUDE_BIN with a backslash is a path on Windows", () => {
    const r = findClaudeBin({ env: { ...WIN_ENV, CLAUDE_MANAGER_CLAUDE_BIN: "D:\\c\\claude.exe" }, home: H, platform: "win32", exists: () => true });
    expect(r).toEqual({ path: "D:\\c\\claude.exe", source: "env", found: true });
  });
});

describe("process groups", () => {
  test("win32 ends the tree with taskkill /T /F, whatever the signal", () => {
    const seen: string[][] = [];
    const run = (argv: string[]) => (seen.push(argv), { exitCode: 0, stderr: "" });
    expect(signalGroup(4321, "SIGINT", "win32", run)).toBe(true);
    expect(signalGroup(4321, "SIGKILL", "win32", run)).toBe(true);
    expect(seen).toEqual([taskkillArgv(4321), taskkillArgv(4321)]);
    expect(taskkillArgv(4321)).toEqual(["taskkill", "/PID", "4321", "/T", "/F"]);
  });

  test("win32: taskkill not finding the pid falls back to the pid itself, false when it is gone", async () => {
    const gone = Bun.spawn([process.execPath, "-e", ""]);
    await gone.exited; // a pid that just ended: nothing real is signalled
    expect(signalGroup(gone.pid, "SIGTERM", "win32", () => ({ exitCode: 128, stderr: "not found" }))).toBe(false);
  });

  posixOnly("process groups and signals").test("Unix signals the group and never runs taskkill", async () => {
    const child = Bun.spawn(["sleep", "30"], { ...ownGroup("darwin") });
    let ran = false;
    expect(signalGroup(child.pid, "SIGKILL", "darwin", () => ((ran = true), { exitCode: 0, stderr: "" }))).toBe(true);
    await child.exited;
    expect(ran).toBe(false);
    expect(child.signalCode).toBe("SIGKILL");
  });

  posixOnly("process groups and signals").test("signalGroupOnly never falls back to the pid: no group, no signal", async () => {
    const child = Bun.spawn(["sleep", "30"]); // not detached: it leads no group of its own
    expect(signalGroupOnly(child.pid, "SIGKILL", "darwin")).toBe(false);
    expect(child.killed).toBe(false);
    expect(signalGroup(child.pid, "SIGKILL", "darwin")).toBe(true); // the plain variant still reaches the pid
    await child.exited;
    expect(child.signalCode).toBe("SIGKILL");
  });

  test("spawn options: hidden and attached on win32 (S4), detached and untouched elsewhere", () => {
    expect(ownGroup("win32")).toEqual({ windowsHide: true });
    expect(hidden("win32")).toEqual({ windowsHide: true });
    expect(ownGroup("darwin")).toEqual({ detached: true });
    expect(ownGroup("linux")).toEqual({ detached: true });
    expect(hidden("darwin")).toEqual({});
  });
});

describe("loop checks", () => {
  test("win32 runs cmd.exe /d /s /c with the command quoted once and passed verbatim", () => {
    expect(checkSpawn(`bun test "a b"`, "win32")).toEqual({
      argv: ["cmd.exe", "/d", "/s", "/c", `"bun test "a b""`],
      opts: { windowsHide: true, windowsVerbatimArguments: true },
    });
  });

  test("win32 joins the lines of a multi-line command with &, as cmd /c reads one line", () => {
    expect(checkSpawn("bun install\r\n\n  bun test  \n", "win32").argv.at(-1)).toBe(`"bun install & bun test"`);
  });

  test("a check past its time limit is killed and reported as timed out", async () => {
    const t0 = Date.now();
    expect((await runCheck(isWin ? "ping -n 31 127.0.0.1 >NUL" : "sleep 30", tmpdir(), 200)).exit).toBe(CHECK_TIMEOUT_EXIT);
    expect(Date.now() - t0).toBeLessThan(5000);
  });

  test("Unix keeps sh -c and no extra options", () => {
    expect(checkSpawn("bun test", "darwin")).toEqual({ argv: ["sh", "-c", "bun test"], opts: {} });
  });
});

describe("hidden launch (Windows)", () => {
  const spec = (argv: string[], log: string | null) => launchSpec(argv, { cwd: "C:\\work dir", env: { KEEP: "1" }, log, out: "C:\\t\\pid" });

  test("no path enters command text: argv and the log travel in env vars that cmd expands once", () => {
    const s = spec(["C:\\Program Files (x86)\\cm\\claude-manager.exe", "host", "serve"], "C:\\Users\\a&b\\host.log");
    expect(s.argv).toEqual(["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", LAUNCH_SCRIPT]);
    expect(LAUNCH_SCRIPT).not.toContain("Program Files");
    expect(LAUNCH_SCRIPT).toContain("CreateNoWindow = $true");
    expect(LAUNCH_SCRIPT).toContain("UseShellExecute = $false");
    expect(s.env.CM_LAUNCH_LINE).toBe(`/d /s /c ""%CM_LAUNCH_A0%" "%CM_LAUNCH_A1%" "%CM_LAUNCH_A2%" < NUL >> "%CM_LAUNCH_LOG%" 2>&1"`);
    expect(s.env).toMatchObject({ KEEP: "1", CM_LAUNCH_A0: "C:\\Program Files (x86)\\cm\\claude-manager.exe", CM_LAUNCH_A2: "serve", CM_LAUNCH_LOG: "C:\\Users\\a&b\\host.log", CM_LAUNCH_CWD: "C:\\work dir", CM_LAUNCH_OUT: "C:\\t\\pid" });
  });

  test("without a log the output goes to NUL", () => {
    expect(spec(["a.exe"], null).env.CM_LAUNCH_LINE).toBe(`/d /s /c ""%CM_LAUNCH_A0%" < NUL > NUL 2>&1"`);
  });

  test("a quote or line break, which cmd cannot carry, is refused", () => {
    expect(() => spec(["a.exe", 'x"y'], null)).toThrow(/quote or line break/);
    expect(() => spec(["a.exe"], "C:\\l\nx")).toThrow(/quote or line break/);
  });
});

// Windows CI only (S4 follow-up): a host started through launchHidden outlives the CLI that started it, ignores a
// Ctrl-C sent to that CLI's console, and has no console window. The launcher runs detached (no console of its own),
// allocates one, starts the stand-in host, optionally sends CTRL_C_EVENT to everything on its console, then exits.
describe.skipIf(process.platform !== "win32")("Windows: launchHidden survives its launcher", () => {
  const SRC = resolve(import.meta.dir, "..", "src", "machine", "launch.win.ts").replaceAll("\\", "/");
  const CHILD = `import { dlopen, FFIType } from "bun:ffi";
const k = dlopen("kernel32.dll", { GetConsoleWindow: { args: [], returns: FFIType.ptr } });
const hwnd = k.symbols.GetConsoleWindow();
await Bun.write(process.argv[2], JSON.stringify({ pid: process.pid, hwnd: hwnd === null ? 0 : Number(hwnd) }));
setTimeout(() => {}, 60_000);`;
  const LAUNCHER = `import { dlopen, FFIType } from "bun:ffi";
import { launchHidden } from "${SRC}";
const [child, out, ctrlC] = process.argv.slice(2);
const k = dlopen("kernel32.dll", { AllocConsole: { args: [], returns: FFIType.bool }, GenerateConsoleCtrlEvent: { args: [FFIType.u32, FFIType.u32], returns: FFIType.bool } });
k.symbols.AllocConsole();
process.on("SIGINT", () => {});
const wrapper = await launchHidden([process.execPath, child, out], { cwd: process.cwd(), env: process.env, log: null });
await Bun.write(out + ".wrapper", String(wrapper));
if (ctrlC === "1") { await Bun.sleep(1500); k.symbols.GenerateConsoleCtrlEvent(0, 0); await Bun.sleep(500); }
process.exit(0);`;

  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (err) {
      return (err as NodeJS.ErrnoException).code === "EPERM";
    }
  };

  for (const ctrlC of [false, true]) {
    test(ctrlC ? "survives a Ctrl-C to the launcher's console, with no window" : "survives the launcher exiting, with no window", async () => {
      const dir = mkdtempSync(join(tmpdir(), "cm-launch-test-"));
      const out = join(dir, "child.json");
      writeFileSync(join(dir, "child.ts"), CHILD);
      writeFileSync(join(dir, "launcher.ts"), LAUNCHER);
      try {
        const launcher = Bun.spawn([process.execPath, join(dir, "launcher.ts"), join(dir, "child.ts"), out, ctrlC ? "1" : "0"], { cwd: dir, detached: true, stdio: ["ignore", "ignore", "ignore"] });
        expect(await launcher.exited).toBe(0);
        for (const end = Date.now() + 15_000; !existsSync(out) && Date.now() < end; ) await Bun.sleep(100);
        const child = JSON.parse(readFileSync(out, "utf8")) as { pid: number; hwnd: number };
        await Bun.sleep(1000);
        expect(alive(child.pid)).toBe(true);
        expect(child.hwnd).toBe(0); // CREATE_NO_WINDOW: a console with no window at all
        signalGroup(Number(readFileSync(`${out}.wrapper`, "utf8")), "SIGKILL"); // taskkill /T: the cmd wrapper and the child
      } finally {
        rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); // Windows: the killed child may still hold a file briefly
      }
    }, 40_000);
  }
});
