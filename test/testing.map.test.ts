import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { mapTests, testStem } from "../src/testing/test.map.ts";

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

test("maps a changed module to the tests that import it, not to unrelated ones", () => {
  put("src/util/dates.ts");
  put("test/report.test.ts", 'import { fmt } from "../src/util/dates.ts";\n');
  put("test/cli.test.ts", 'const d = require("../src/util/dates");\n');
  put("test/unrelated.test.ts", 'import { x } from "../src/util/datesheet.ts";\n');
  put("tests/test_job.py", "from app.dates import fmt\n");
  const m = mapTests(root, ["src/util/dates.ts"]);
  expect(m.tests).toEqual(["test/cli.test.ts", "test/report.test.ts", "tests/test_job.py"]);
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
