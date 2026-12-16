import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { alsoRunFor } from "../src/testing/test.also.ts";
import { mapTests, MAX_TEST_FILES } from "../src/testing/test.map.ts";

const repo = join(import.meta.dir, "..");
let root: string;
let log: ReturnType<typeof spyOn>;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cm-testalso-"));
  log = spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  log.mockRestore();
  rmSync(root, { recursive: true, force: true });
});

const put = (rel: string, text = "") => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};

// The two 3.23.1 CI failures: neither test imports the file whose behaviour changed.
test("a change to the identity line's hook selects the dispatch test that runs the hook as a subprocess", () => {
  for (const f of ["src/commands/hook.lifecycle.ts", "src/host/host.brain.inject.ts", "src/host/manager.label.ts"]) {
    expect(mapTests(repo, [f]).tests).toContain("test/workspace.dispatch.test.ts");
  }
});

test("a change to the handoff menu or its texts selects the terminal tab test that renders it", () => {
  for (const f of ["src/web/components/handoff.menu.tsx", "src/web/lib/handoff.ts", "src/web/components/manager.session.menu.tsx"]) {
    expect(mapTests(repo, [f]).tests).toContain("test/web.term.tab.test.ts");
  }
});

test("a change to approvals selects the approvals tests", () => {
  const tests = alsoRunFor(["src/host/approvals.ts"]).map((a) => a.test);
  expect(tests).toContain("test/manager.approvals.test.ts");
  expect(alsoRunFor(["src/host/unrelated.ts"])).toEqual([]);
});

test("a test two imports away is selected, after the direct ones; three away is not", () => {
  put("src/a.ts");
  put("src/b.ts", 'import "./a.ts";\n');
  put("src/c.ts", 'import "./b.ts";\n');
  put("test/direct.test.ts", 'import "../src/a.ts";\n');
  put("test/two.test.ts", 'import "../src/b.ts";\n');
  put("test/three.test.ts", 'import "../src/c.ts";\n');
  expect(mapTests(root, ["src/a.ts"]).tests).toEqual(["test/direct.test.ts", "test/two.test.ts"]);
});

test("at the cap the also-run tests are dropped last and the note names them and why", () => {
  put("src/host/approvals.ts");
  for (let i = 0; i < MAX_TEST_FILES - 2; i++) put(`test/d${String(i).padStart(2, "0")}.test.ts`, 'import "../src/host/approvals.ts";\n');
  put("test/two.test.ts", 'import "../src/mid.ts";\n');
  put("src/mid.ts", 'import "./host/approvals.ts";\n');
  put("test/manager.approvals.test.ts");
  put("test/approvals.test.ts");
  const m = mapTests(root, ["src/host/approvals.ts"]);
  expect(m.tests).toHaveLength(MAX_TEST_FILES);
  expect(m.tests.at(-1)).toBe("test/two.test.ts");
  expect(m.note).toContain("left out 1");
  expect(m.note).toContain("test/manager.approvals.test.ts (also run: approvals");
  expect(log).toHaveBeenCalledWith(m.note);
});

test("a selection that fits has no note", () => {
  put("src/a.ts");
  put("test/a.test.ts");
  expect(mapTests(root, ["src/a.ts"]).note).toBeNull();
});
