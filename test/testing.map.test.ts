import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { breadthProblem, mapTests, MAX_TEST_FILES, testStem } from "../src/testing/test.map.ts";

let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "cm-testmap-")); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

const put = (rel: string, text = "") => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};

test("testStem names the module a test file belongs to", () => {
  expect(testStem("a/foo.test.ts")).toBe("foo");
  expect(testStem("foo.api.test.tsx")).toBe("foo.api");
  expect(testStem("test_foo.py")).toBe("foo");
  expect(testStem("pkg/foo_test.go")).toBe("foo");
  expect(testStem("foo.ts")).toBeNull();
});

test("maps a changed file to its same-name tests across ecosystems", () => {
  for (const f of ["src/foo.ts", "src/bar.py", "svc/baz.go"]) put(f);
  for (const t of ["test/foo.test.ts", "test/foo.api.test.ts", "test/other.test.ts", "tests/test_bar.py", "svc/baz_test.go"]) put(t);
  const m = mapTests(root, ["src/foo.ts", "src/bar.py", "svc/baz.go"]);
  expect(m.tests).toEqual(["svc/baz_test.go", "test/foo.api.test.ts", "test/foo.test.ts", "tests/test_bar.py"]);
  expect(m.sources).toEqual(["src/foo.ts", "src/bar.py", "svc/baz.go"]);
});

test("maps a changed module to the tests whose import resolves to it", () => {
  put("src/util/dates.ts");
  put("test/report.test.ts", 'import { fmt } from "../src/util/dates.ts";\n');
  put("test/cli.test.ts", 'const d = require("../src/util/dates");\n');
  put("test/lazy.test.ts", 'const d = await import("../src/util/dates.js");\n');
  put("test/unrelated.test.ts", 'import { x } from "../src/util/datesheet.ts";\n');
  put("tests/test_job.py", "from src.util.dates import fmt\n");
  put("tests/test_other.py", "from app.dates import fmt\n");
  const m = mapTests(root, ["src/util/dates.ts"]);
  expect(m.tests).toEqual(["test/cli.test.ts", "test/lazy.test.ts", "test/report.test.ts"]);
  put("src/util/dates.py");
  expect(mapTests(root, ["src/util/dates.py"]).tests).toEqual(["tests/test_job.py"]);
});

test("a folder index and a tsconfig alias resolve; the same basename in another folder does not match", () => {
  put("tsconfig.json", '{ // comment\n "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["src/*"] }, }, }');
  put("src/lib/index.ts");
  put("src/lib/dates.ts");
  put("src/other/dates.ts");
  put("test/a.test.ts", 'import { l } from "../src/lib";\n');
  put("test/b.test.ts", 'import { d } from "@/lib/dates";\n');
  put("test/c.test.ts", 'import { d } from "../src/other/dates";\n');
  put("test/d.test.ts", 'import { d } from "dates";\n');
  expect(mapTests(root, ["src/lib/index.ts"]).tests).toEqual(["test/a.test.ts"]);
  expect(mapTests(root, ["src/lib/dates.ts"]).tests).toEqual(["test/b.test.ts"]);
});

test("a sub-package's tests are picked only when something in that package changed", () => {
  put("package.json", "{}");
  put("sub/package.json", "{}");
  put("src/api.ts");
  put("sub/src/api.ts");
  put("test/api.test.ts");
  put("sub/test/api.test.ts");
  expect(mapTests(root, ["src/api.ts"]).tests).toEqual(["test/api.test.ts"]);
  expect(mapTests(root, ["sub/src/api.ts"]).tests).toEqual(["sub/test/api.test.ts"]);
});

test("a selection above the cap is refused without sending the agent to ask", () => {
  expect(breadthProblem(MAX_TEST_FILES)).toBeNull();
  const msg = breadthProblem(MAX_TEST_FILES + 1)!;
  expect(msg).toContain(`shared code (${MAX_TEST_FILES + 1} test files`);
  expect(msg).toContain("go on with targeted tests");
  expect(msg).not.toMatch(/ask the owner|May I run/i);
});

test("a changed test file maps to itself; a deleted one is skipped", () => {
  put("test/a.test.ts");
  expect(mapTests(root, ["test/a.test.ts", "test/gone.test.ts"]).tests).toEqual(["test/a.test.ts"]);
});

test("nothing maps: no tests, and node_modules tests are never picked up", () => {
  put("src/lonely.ts");
  put("node_modules/dep/lonely.test.ts", 'import "../src/lonely";');
  put("README.md");
  const m = mapTests(root, ["src/lonely.ts", "README.md"]);
  expect(m.tests).toEqual([]);
  expect(m.sources).toEqual(["src/lonely.ts"]);
});
