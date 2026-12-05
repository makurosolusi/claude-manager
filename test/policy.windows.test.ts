import { describe, expect, test } from "bun:test";
import { win32 } from "node:path";
import { hostSockPath } from "../src/host/host.paths.ts";
import { isSecretPath } from "../src/policy/policy.eval.paths.ts";
import { baseName, shellCalls, type Dialect } from "../src/policy/policy.shell.ts";
import { changesProtection, deletesFolder, isProtectionFile } from "../src/policy/policy.three.ts";
import { snapshotFor, useProject } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Windows command shapes the policy must read: `.exe` names, `\` paths, cmd and PowerShell wrappers.
useTempHome();
const { bash, call } = useProject();
const snap = () => snapshotFor("ask");
const ps = (command: string) => call(snap(), "coder", "PowerShell", { command });
const argvs = (s: string, d: Dialect = "sh") => shellCalls(s, d).map((c) => c.argv.join(" "));

describe("baseName", () => {
  test.each([
    ["C:\\x\\claude-manager.EXE", "claude-manager"], ["claude-manager.exe", "claude-manager"], ["/usr/bin/git", "git"], ["RM", "rm"],
    ["x\\y/npm.cmd", "npm"], ["run.BAT", "run"], ["more.com", "more"], ["a.exe.txt", "a.exe.txt"], ["", ""],
  ])("%j is %j", (word, want) => expect(baseName(word)).toBe(want));

  test("a Windows binary name hits self-protection", () => {
    expect(bash(snap(), "coder", "claude-manager.exe protect off").cap).toBe("control");
    expect(bash(snap(), "coder", "'C:\\Users\\x\\bin\\Claude-Manager.EXE' policy set coder push allow").cap).toBe("control");
    expect(ps("git.exe push").decision).toBe("ask");
  });
});

describe("shellCalls dialects", () => {
  test.each<[string, Dialect, string[]]>([
    ['"C:\\x\\claude-manager.exe" protect off', "sh", ["C:\\x\\claude-manager.exe protect off"]], // bash keeps \ before a plain char
    ['"a\\"b\\$c"', "sh", ['a"b$c']],
    ["C:\\x\\rm.exe -r C:\\y", "ps", ["C:\\x\\rm.exe -r C:\\y"]],
    ["c`laude-manager protect off; Get-Item x | Out-Null", "ps", ["claude-manager protect off", "Get-Item x", "Out-Null"]],
    ["<# hidden #> rm -r x", "ps", ["rm -r x"]],
    ["dir | ForEach-Object { rm -r $_ }", "ps", ["dir", "ForEach-Object", "rm -r $_"]],
    ["a && b || c", "ps", ["a", "b", "c"]],
    ["echo # & c^laude-manager protect off", "cmd", ["echo #", "claude-manager protect off"]],
    ["echo ' & rd /s /q x", "cmd", ["echo '", "rd /s /q x"]],
    ["a & b && c || d | e", "cmd", ["a", "b", "c", "d", "e"]],
  ])("%j (%s)", (text, d, want) => expect(argvs(text, d)).toEqual(want));
});

describe("Windows shell wrappers", () => {
  test.each([
    ['cmd /c "claude-manager.exe protect off"', ["claude-manager.exe protect off", "cmd"]],
    ["cmd.exe /d /s /c rm -rf x", ["rm -rf x", "cmd"]],
    ["cmd //c 'a & b'", ["a", "b", "cmd"]],
    ["cmd /D/Cecho x", ["echo x", "cmd"]],
    ["cmd", ["cmd"]],
    ['powershell -NoProfile -ExecutionPolicy Bypass -Command "Remove-Item -Recurse x; git push"', ["Remove-Item -Recurse x", "git push", "powershell"]],
    ["pwsh -nop -w hidden -c 'a | b'", ["a", "b", "pwsh"]],
    ['powershell "claude-manager protect off"', ["claude-manager protect off", "powershell"]],
    ["pwsh -File x.ps1 -c y", ["pwsh -File x.ps1 -c y"]],
    ["iex 'rm -r x'", ["rm -r x"]],
    ['start "" /b claude-manager protect off', [" /b claude-manager protect off", "claude-manager protect off"]],
    ["call wsl -e rm -rf x", ["rm -rf x"]],
  ])("%j", (text, want) => expect(argvs(text)).toEqual(want));

  test("-EncodedCommand and a script on stdin are unreadable", () => {
    for (const s of ["pwsh -enc ZQBjAGgAbwA=", "powershell -NoProfile -EncodedCommand x", "pwsh -e x", "pwsh -ec x", "powershell /enc x", "pwsh -Command -"]) {
      expect(shellCalls(s).some((c) => c.opaque)).toBe(true);
    }
    expect(shellCalls("pwsh -ExecutionPolicy Bypass -c x").some((c) => c.opaque)).toBe(false);
  });

  test("hostile wrappers stay fast", () => {
    for (const s of ["start ".repeat(20_000), "cmd /c ".repeat(20_000), "pwsh -c ".repeat(20_000), "iex ".repeat(20_000), "start cmd /c ".repeat(10_000)]) {
      const t = performance.now();
      shellCalls(s);
      expect(performance.now() - t).toBeLessThan(1000);
    }
  });

  test("decisions", () => {
    expect(bash(snap(), "coder", 'cmd /c "claude-manager.exe protect off"').cap).toBe("control");
    expect(bash(snap(), "coder", "cmd /c rm -rf build")).toMatchObject({ decision: "ask", cap: "delete" });
    expect(bash(snap(), "coder", 'powershell -NoProfile -Command "git push"')).toMatchObject({ decision: "ask", cap: "push" });
    expect(bash(snap(), "coder", "pwsh -enc ZQBjAGgAbwA=")).toMatchObject({ decision: "ask", cap: "control" });
    expect(ps("pwsh -enc ZQBjAGgAbwA=").decision).toBe("ask");
    expect(bash(snapshotFor("off"), "coder", "pwsh -enc x").decision).toBe("default"); // protection off asks nothing
    expect(ps("Remove-Item -Recurse -Force C:\\x").cap).toBe("delete");
    expect(ps('cmd /c "rd /s /q C:\\x"').cap).toBe("delete");
    expect(bash(snap(), "coder", 'pwsh -c "Write-Output hi"').decision).toBe("default");
  });
});

describe("policy.three on Windows", () => {
  test("Windows deletes", () => {
    const del = (s: string) => deletesFolder({ argv: s.split(" "), raw: [], ins: [], outs: [] });
    for (const s of ["Remove-Item -Recurse x", "ri -r x", "del /S x", "rd /s /q x", "rmdir /S x", "erase -Rec x", "RM.EXE -rf x"]) expect(del(s)).toBe(true);
    for (const s of ["Remove-Item x", "rd x", "del x", "rmdir x", "ri -Force x"]) expect(del(s)).toBe(false);
  });

  test("protection files by Windows names", () => {
    const prev = process.env.CLAUDE_MANAGER_HOME;
    process.env.CLAUDE_MANAGER_HOME = "C:\\Users\\x\\.claude-manager"; // test-only
    try {
      const prot = (path: string) => isProtectionFile(path, "C:\\Users\\x\\code", "C:\\Users\\x", win32);
      for (const p of ["%USERPROFILE%\\.claude-manager\\config.json", "$env:USERPROFILE\\.claude-manager\\CONFIG.JSON", "c:\\users\\X\\.Claude-Manager\\host\\a",
        "~/.claude-manager/orders/x", "/c/Users/x/.claude-manager/policy.compiled.json", "..\\.claude-manager\\config.json"]) expect([p, prot(p)]).toEqual([p, true]);
      for (const p of ["C:\\Users\\x\\.claude-manager\\data.db", "D:\\Users\\x\\.claude-manager\\config.json", "config.json"]) expect([p, prot(p)]).toEqual([p, false]);
    } finally {
      if (prev === undefined) delete process.env.CLAUDE_MANAGER_HOME;
      else process.env.CLAUDE_MANAGER_HOME = prev;
    }
  });

  test("the host socket named with \\", () => {
    const ch = (s: string) => changesProtection({ argv: s.split(" "), raw: [], ins: [], outs: [] }, false, "C:\\w");
    expect(ch("nc -U C:\\Users\\x\\.claude-manager\\host\\host.sock")).toBe(true);
    expect(ch("bun C:\\repo\\src\\cli.ts protect off")).toBe(true);
  });

  test("the host's named pipe, in full, by folder or by its bare name", () => {
    const ch = (s: string) => changesProtection({ argv: s.split(" "), raw: [], ins: [], outs: [] }, false, "C:\\w");
    const pipe = hostSockPath("win32", "C:\\Users\\x\\.claude-manager\\host");
    expect(ch(`node -e x ${pipe}`)).toBe(true);
    expect(ch(`pwsh [System.IO.Pipes.NamedPipeClientStream]::new('.','${pipe.slice(9)}')`)).toBe(true);
    expect(ch("bun x.ts \\\\.\\pipe\\claude-manager-*")).toBe(true);
    expect(ch("git checkout claude-manager-fix")).toBe(false);
  });

  test("Windows spellings of secret files", () => {
    for (const p of [".env.", ".env ", ".env::$DATA", "C:\\Users\\x\\.ssh\\id_rsa", "id_rsa."]) expect([p, isSecretPath(p)]).toEqual([p, true]);
    expect(isSecretPath(".env.example.")).toBe(false);
  });
});
