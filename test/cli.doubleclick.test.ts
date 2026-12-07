import { describe, expect, test } from "bun:test";
import { DOUBLE_CLICK_MESSAGE, consoleProcessCount, isDoubleClickLaunch } from "../src/cli.doubleclick.ts";

describe("isDoubleClickLaunch", () => {
  test("bare run alone in its console on Windows is a double-click", () => {
    expect(isDoubleClickLaunch([], "win32", 1)).toBe(true);
  });
  test("a shared console (PowerShell, cmd) is a normal run", () => {
    expect(isDoubleClickLaunch([], "win32", 2)).toBe(false);
    expect(isDoubleClickLaunch([], "win32", 0)).toBe(false);
  });
  test("without a terminal on stdin and stdout it never pauses", () => {
    expect(isDoubleClickLaunch([], "win32", 1, false)).toBe(false);
  });
  test("any argument, or another platform, is a normal run", () => {
    expect(isDoubleClickLaunch(["doctor"], "win32", 1)).toBe(false);
    expect(isDoubleClickLaunch([], "darwin", 1)).toBe(false);
    expect(isDoubleClickLaunch([], "linux", 1)).toBe(false);
  });
  test("the message names the first command and the Enter prompt", () => {
    expect(DOUBLE_CLICK_MESSAGE).toContain("claude-manager doctor");
    expect(DOUBLE_CLICK_MESSAGE).toContain("Press Enter");
  });
  test("off Windows the console count is 0, so nothing ever pauses", () => {
    if (process.platform !== "win32") expect(consoleProcessCount()).toBe(0);
  });
});
