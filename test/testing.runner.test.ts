import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { niced, timeoutMs, DEFAULT_TIMEOUT_MIN } from "../src/testing/test.exec.ts";
import { buildPlan, countLine, detectRunner } from "../src/testing/test.runner.ts";

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "cm-runner-")); });
afterEach(() => rmSync(root, { recursive: true, force: true }));
const put = (f: string, text: string) => writeFileSync(join(root, f), text);

test("bun project: bun test with the mapped files", () => {
  put("package.json", JSON.stringify({ scripts: { test: "bun test" } }));
  expect(detectRunner(root)).toBe("bun");
  const { argv } = buildPlan("bun", root, ["test/a.test.ts"], ["src/a.ts"]);
  expect(argv.slice(1)).toEqual(["test", "test/a.test.ts"]);
});

test("a bun.lock project with no test script is bun", () => {
  put("package.json", "{}");
  put("bun.lock", "");
  expect(detectRunner(root)).toBe("bun");
});

test("vitest: related over the changed files, run once", () => {
  put("package.json", JSON.stringify({ devDependencies: { vitest: "^3.0.0" } }));
  expect(detectRunner(root)).toBe("vitest");
  expect(buildPlan("vitest", root, ["a.test.ts"], ["a.ts"]).argv).toEqual(["npx", "vitest", "related", "a.ts", "a.test.ts", "--run"]);
});

test("jest: --findRelatedTests; the test script wins over a stray dependency", () => {
  put("package.json", JSON.stringify({ scripts: { test: "jest --ci" }, devDependencies: { vitest: "1" } }));
  expect(detectRunner(root)).toBe("jest");
  expect(buildPlan("jest", root, [], ["a.ts"]).argv).toEqual(["npx", "jest", "--findRelatedTests", "a.ts"]);
});

test("pytest from pyproject.toml", () => {
  put("pyproject.toml", "[tool.pytest.ini_options]\n");
  expect(detectRunner(root)).toBe("pytest");
  expect(buildPlan("pytest", root, ["tests/test_a.py"], ["a.py"]).argv).toEqual(["pytest", "tests/test_a.py"]);
});

test("go from go.mod: one go test per package", () => {
  put("go.mod", "module x\n");
  expect(detectRunner(root)).toBe("go");
  expect(buildPlan("go", root, ["svc/a_test.go"], ["svc/a.go", "main.go"]).argv).toEqual(["go", "test", ".", "./svc"]);
});

test("a project with no known runner is an error", () => {
  expect(() => detectRunner(root)).toThrow(/no test runner found/);
});

test("full plans take no file list", () => {
  put("go.mod", "module x\n");
  expect(buildPlan("go", root, [], [], true).argv).toEqual(["go", "test", "./..."]);
  expect(buildPlan("pytest", root, ["x"], [], true).argv).toEqual(["pytest"]);
});

test("the run is niced except on Windows; --timeout is minutes above zero", () => {
  expect(niced(["bun", "test"], "linux")).toEqual(["nice", "-n", "10", "bun", "test"]);
  expect(niced(["bun", "test"], "win32")).toEqual(["bun", "test"]);
  expect(timeoutMs(undefined)).toBe(DEFAULT_TIMEOUT_MIN * 60_000);
  expect(timeoutMs("2")).toBe(120_000);
  expect(() => timeoutMs("0")).toThrow(/--timeout/);
});

test("reads the test count each runner prints", () => {
  expect(countLine("bun", " 12 pass\n 1 fail\nRan 13 tests")).toBe("12 pass, 1 fail");
  expect(countLine("vitest", " Tests  5 passed (5)")).toBe("5 passed (5)");
  expect(countLine("jest", "Tests:       3 passed, 3 total")).toBe("3 passed, 3 total");
  expect(countLine("pytest", "==== 4 passed in 0.12s ====")).toBe("4 passed");
  expect(countLine("go", "ok  \tx/a\t0.1s\nFAIL\tx/b")).toBe("1 package(s) ok, 1 failed");
  expect(countLine("bun", "nothing")).toBeNull();
});
