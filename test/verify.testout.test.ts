import { describe, expect, test } from "bun:test";
import { isTestCommand, normalizeCommand, parseTestOutput } from "../src/verify/verify.testout.ts";

describe("parseTestOutput", () => {
  test.each([
    ["bun green", "bun test v1.3\n\n 12 pass\n 0 fail\n 30 expect() calls\nRan 12 tests", { runner: "bun", pass: 12, fail: 0 }],
    ["bun with failures", " 3 pass\n 2 fail\nRan 5 tests across 1 file.", { runner: "bun", pass: 3, fail: 2 }],
    ["bun, latest run wins", " 3 pass\n 1 fail\n...\n 4 pass\n 0 fail\n", { runner: "bun", pass: 4, fail: 0 }],
    ["jest", "Tests:       1 failed, 2 skipped, 5 passed, 8 total\nTime: 1s", { runner: "jest", pass: 5, fail: 1, skip: 2 }],
    ["jest, all failed", "Tests:       2 failed, 2 total", { runner: "jest", pass: 0, fail: 2 }],
    ["vitest", " Test Files  1 passed (1)\n      Tests  2 failed | 8 passed (10)", { runner: "vitest", pass: 8, fail: 2 }],
    ["pytest passed", "============ 6 passed in 0.12s ============", { runner: "pytest", pass: 6, fail: 0 }],
    ["pytest mixed", "=== 1 failed, 3 passed in 0.4s ===", { runner: "pytest", pass: 3, fail: 1 }],
    ["bun with skips", " 3 pass\n 2 skip\n 1 todo\n 0 fail\nRan 6 tests", { runner: "bun", pass: 3, fail: 0, skip: 2 }],
    ["pytest skips", "=== 1 failed, 3 passed, 2 skipped in 0.4s ===", { runner: "pytest", pass: 3, fail: 1, skip: 2 }],
    ["vitest skips", "      Tests  8 passed | 1 skipped (9)", { runner: "vitest", pass: 8, fail: 0, skip: 1 }],
    ["go ok", "ok  \tgithub.com/x/y\t0.5s\nok  \tgithub.com/x/z\t1.2s", { runner: "go", pass: 2, fail: 0 }],
    ["go fail", "--- FAIL: TestA (0.00s)\nFAIL\tgithub.com/x/y\t0.1s\nFAIL", { runner: "go", pass: 0, fail: 3 }],
  ])("%s", (_n, text, want) => {
    expect(parseTestOutput(text)).toEqual(want as never);
  });

  test.each([["empty", ""], ["a cut-off run", "bun test v1.3\n(pass) a\n(pass) b"], ["prose", "all tests pass, trust me"]])("%s parses as null", (_n, text) => {
    expect(parseTestOutput(text)).toBeNull();
  });
});

describe("test commands", () => {
  test.each(["bun test", "bun run test", "cd /app && bun test test/x.test.ts", "CI=1 npm test", "npx vitest run", "python -m pytest -q", "go test ./...", "cargo test"])("%s is a test run", (c) => {
    expect(isTestCommand(c)).toBe(true);
  });
  test.each(["bun run typecheck", "echo bun test", "git status", "cat test.log"])("%s is not", (c) => {
    expect(isTestCommand(c)).toBe(false);
  });
  test("normalizeCommand strips cd hops and env assignments and collapses whitespace", () => {
    expect(normalizeCommand("cd  /a/b &&  CI=1   FOO=x bun   test")).toBe("bun test");
  });
});
