import { describe, expect, test } from "bun:test";
import { baseName } from "../src/policy/policy.shell.ts";
import { snapshotFor, useProject } from "./policy.eval.fixture.ts";
import { useTempHome } from "./test.home.ts";

// Windows command shapes the policy must read: `.exe` names, `\` paths, cmd and PowerShell wrappers.
useTempHome();
const { bash, call } = useProject();
const snap = () => snapshotFor("ask");

describe("baseName", () => {
  test.each([
    ["C:\\x\\claude-manager.EXE", "claude-manager"], ["claude-manager.exe", "claude-manager"], ["/usr/bin/git", "git"], ["RM", "rm"],
    ["x\\y/npm.cmd", "npm"], ["run.BAT", "run"], ["more.com", "more"], ["a.exe.txt", "a.exe.txt"], ["", ""],
  ])("%j is %j", (word, want) => expect(baseName(word)).toBe(want));

  test("a Windows binary name hits self-protection", () => {
    expect(bash(snap(), "coder", "claude-manager.exe protect off").cap).toBe("control");
    expect(bash(snap(), "coder", "'C:\\Users\\x\\bin\\Claude-Manager.EXE' policy set coder push allow").cap).toBe("control");
    expect(call(snap(), "coder", "PowerShell", { command: "git.exe push" }).decision).toBe("ask");
  });
});
