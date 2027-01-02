import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ALSO_RUN, alsoRunFor } from "../src/testing/test.also.ts";
import { DEPTH2_MAX_TEST_FILES, mapTests, MAX_TEST_FILES } from "../src/testing/test.map.ts";

const repo = join(import.meta.dir, "..");
let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "cm-testalso-")); });
afterEach(() => {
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
  expect(alsoRunFor(["src/host/unrelated.ts"]).map((a) => a.test)).not.toContain("test/manager.approvals.test.ts");
  expect(alsoRunFor(["scripts/unrelated.ts"])).toEqual([]);
});

// T-2609: a frame, an icon without a movement and a link to no page were merged; the tests that forbid them read every file and import none.
test("a change selects the rule tests that read every file: a page's, all code's and the release notes'", () => {
  const page = mapTests(repo, ["src/web/components/people.bubble.tsx"]).tests;
  for (const t of ["test/web.calm.surfaces.test.ts", "test/icons.motion.test.ts", "test/web.lang.test.ts", "test/fs.guard.test.ts"]) expect(page).toContain(t);
  expect(mapTests(repo, ["src/web/icons.motion.css"]).tests).toContain("test/icons.motion.test.ts");
  const code = mapTests(repo, ["src/host/manager.label.ts"]).tests;
  expect(code).toContain("test/path.real.test.ts");
  expect(code).not.toContain("test/web.calm.surfaces.test.ts");
  expect(mapTests(repo, ["changes/README.md"]).tests).toEqual(["test/changes.links.test.ts"]);
});

test("a change selects the shipped-words rule, and a changed prompt the pinned manager file", () => {
  expect(alsoRunFor(["src/web/lib/machine.card.ts"]).map((a) => a.test)).toContain("test/context.nudge.test.ts");
  for (const f of ["src/roles/prompts/manager.prompt.ts", "src/roles/roles.render.ts"]) {
    expect(mapTests(repo, [f]).tests).toContain("test/install.divisions.test.ts");
  }
});

test("every test an entry names exists", () => {
  expect(ALSO_RUN.flatMap((e) => e.tests).filter((t) => !existsSync(join(repo, t)))).toEqual([]);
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

test("tests two imports away have their own budget and come after the also-run ones", () => {
  put("src/host/approvals.ts");
  put("src/mid.ts", 'import "./host/approvals.ts";\n');
  put("test/manager.approvals.test.ts");
  for (let i = 0; i < DEPTH2_MAX_TEST_FILES + 3; i++) put(`test/v${String(i).padStart(2, "0")}.test.ts`, 'import "../src/mid.ts";\n');
  const m = mapTests(root, ["src/host/approvals.ts"]);
  expect(m.tests).toHaveLength(1 + DEPTH2_MAX_TEST_FILES);
  expect(m.tests[0]).toBe("test/manager.approvals.test.ts");
  expect(m.note).toContain("left out 3");
  expect(m.note).toContain(`test/v${DEPTH2_MAX_TEST_FILES}.test.ts (two imports away, over the ${DEPTH2_MAX_TEST_FILES} test budget`);
});

test("at the cap the depth-2 tests are dropped before the also-run ones, and the note names them and why", () => {
  put("src/host/approvals.ts");
  for (let i = 0; i < MAX_TEST_FILES - 2; i++) put(`test/d${String(i).padStart(2, "0")}.test.ts`, 'import "../src/host/approvals.ts";\n');
  put("test/two.test.ts", 'import "../src/mid.ts";\n');
  put("src/mid.ts", 'import "./host/approvals.ts";\n');
  put("test/manager.approvals.test.ts");
  put("test/approvals.test.ts");
  const m = mapTests(root, ["src/host/approvals.ts"]);
  expect(m.tests).toHaveLength(MAX_TEST_FILES);
  expect(m.tests.at(-1)).toBe("test/manager.approvals.test.ts");
  expect(m.note).toContain("left out 1");
  expect(m.note).toContain("test/two.test.ts (two imports away, over the cap of 80)");
});

test("a selection that fits has no note", () => {
  put("src/a.ts");
  put("test/a.test.ts");
  expect(mapTests(root, ["src/a.ts"]).note).toBeNull();
});
