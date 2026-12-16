import { existsSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { importedChanged, readAliases } from "./test.imports.ts";

/** Directories never searched for tests: dependencies, VCS data and build output. */
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "out", "coverage", ".venv", "venv", "__pycache__", ".next", "target", "vendor"]);
const TEST_JS = /^(.*)\.(?:test|spec)\.[cm]?[jt]sx?$/;
const TEST_PY_PREFIX = /^test_(.+)\.py$/;
const TEST_SUFFIX = /^(.+)_test\.(?:py|go)$/;
const SOURCE_EXT = /\.(?:[cm]?[jt]sx?|py|go)$/;
/** A folder with one of these is its own package: its tests are picked only when something inside it changed. */
const PACKAGE_MARKERS = ["package.json", "pyproject.toml", "go.mod"];
/** A targeted run selects at most this many test files; more means the change touches shared code. */
export const MAX_TEST_FILES = 80;

/** The refusal for a selection above the cap, or null when it is small enough to run. */
export function breadthProblem(count: number): string | null {
  return count <= MAX_TEST_FILES ? null : `This change touches shared code (${count} test files, more than ${MAX_TEST_FILES}). Run a narrower set, ` +
    'or ask the owner: "May I run the full suite? Reason: <why>". Nothing was run.';
}

/** What a test file is named after (`foo` for foo.test.ts, foo.api.test.ts, test_foo.py, foo_test.go), or null when it is no test file. */
export function testStem(file: string): string | null {
  const name = basename(file);
  return TEST_JS.exec(name)?.[1] ?? TEST_PY_PREFIX.exec(name)?.[1] ?? TEST_SUFFIX.exec(name)?.[1] ?? null;
}

/** Every test file under `root` (relative paths), found by name. */
export function listTests(root: string, dir = ""): string[] {
  const out: string[] = [];
  for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
    const rel = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) out.push(...listTests(root, rel));
    } else if (testStem(rel) !== null) out.push(rel);
  }
  return out;
}

const stemOf = (file: string) => basename(file).replace(/\.[^.]+$/, "");

/** The folder (relative, "" for the project itself) of the nearest package that holds `file`. */
function packageDir(root: string, file: string): string {
  for (let d = dirname(file); d !== "." && d !== "/"; d = dirname(d)) {
    if (PACKAGE_MARKERS.some((m) => existsSync(join(root, d, m)))) return d;
  }
  return "";
}

export interface TestMapping {
  /** Test files to run (relative to the root), sorted. */
  tests: string[];
  /** Changed files that exist and are not tests: the ones the tests were looked up for. */
  sources: string[];
}

/**
 * Maps changed files to tests: the changed tests themselves, tests named after a changed file, and tests that directly
 * import one (the specifier must resolve to the changed file). A test in a sub-package is picked only when a changed
 * file lives in that sub-package.
 */
export function mapTests(root: string, changed: string[]): TestMapping {
  const existing = changed.filter((f) => existsSync(join(root, f)));
  const tests = new Set(existing.filter((f) => testStem(f) !== null));
  const sources = existing.filter((f) => testStem(f) === null && SOURCE_EXT.test(f));
  const touched = new Set(existing.map((f) => packageDir(root, f)));
  const all = listTests(root).filter((t) => !tests.has(t) && touched.has(packageDir(root, t)));
  const stems = sources.map(stemOf);
  const sourceDirs = new Set(sources.filter((s) => s.endsWith(".go")).map(dirname));
  for (const t of all) {
    const ts = testStem(t)!;
    if (stems.some((s) => ts === s || ts.startsWith(`${s}.`)) || (t.endsWith("_test.go") && sourceDirs.has(dirname(t)))) tests.add(t);
  }
  if (sources.length) {
    const abs = new Set(sources.map((s) => join(root, s)));
    const aliases = readAliases(root);
    for (const t of all) {
      if (!tests.has(t) && importedChanged(join(root, t), root, abs, aliases).length) tests.add(t);
    }
  }
  return { tests: [...tests].sort(), sources };
}
