import { describe, expect, test } from "bun:test";
import { win32 } from "node:path";
import { claudeKnownDirs, claudeNames, findClaudeBin } from "../src/claude/claude.bin.ts";
import { checkSpawn } from "../src/host/job.runner.ts";
import { hidden, ownGroup, signalGroup, taskkillArgv } from "../src/machine/process.group.ts";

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
    const gone = Bun.spawn(["true"]);
    await gone.exited; // a pid that just ended: nothing real is signalled
    expect(signalGroup(gone.pid, "SIGTERM", "win32", () => ({ exitCode: 128, stderr: "not found" }))).toBe(false);
  });

  test("Unix signals the group and never runs taskkill", async () => {
    const child = Bun.spawn(["sleep", "30"], { ...ownGroup("darwin") });
    let ran = false;
    expect(signalGroup(child.pid, "SIGKILL", "darwin", () => ((ran = true), { exitCode: 0, stderr: "" }))).toBe(true);
    await child.exited;
    expect(ran).toBe(false);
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

  test("Unix keeps sh -c and no extra options", () => {
    expect(checkSpawn("bun test", "darwin")).toEqual({ argv: ["sh", "-c", "bun test"], opts: {} });
  });
});

// Windows CI only: S4 left open whether a non-detached, hidden host outlives the CLI that started it (libuv puts
// non-detached children in a kill-on-close job object). This proves or disproves it on a real Windows runner.
describe.skipIf(process.platform !== "win32")("Windows: a non-detached hidden child outlives its launcher", () => {
  test("the grandchild is still alive after the launcher exits", async () => {
    const script = `const c = Bun.spawn([process.execPath, "-e", "setTimeout(() => {}, 30000)"], { stdio: ["ignore", "ignore", "ignore"], windowsHide: true }); c.unref(); console.log(c.pid);`;
    const launcher = Bun.spawn([process.execPath, "-e", script], { stdout: "pipe", windowsHide: true });
    const pid = Number((await new Response(launcher.stdout).text()).trim());
    await launcher.exited;
    await Bun.sleep(1000);
    const alive = (() => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (err) {
        return (err as NodeJS.ErrnoException).code === "EPERM"; // ESRCH: the job object took it down with the launcher
      }
    })();
    if (alive) signalGroup(pid, "SIGKILL");
    expect(alive).toBe(true);
  });
});
