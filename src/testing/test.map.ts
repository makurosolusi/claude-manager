import { existsSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { alsoRunFor } from "./test.also.ts";
import { importersOf } from "./test.depth.ts";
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
/** Of those, at most this many may be tests found two imports away, so they cannot crowd out the hand-picked ones. */
export const DEPTH2_MAX_TEST_FILES = 20;

/** The refusal for a selection above the cap, or null when it is small enough to run. */
export function breadthProblem(count: number): string | null {
  return count <= MAX_TEST_FILES ? null : `This change touches shared code (${count} test files, more than ${MAX_TEST_FILES}), too many for one run. Run a narrower set. ` +
    "Don't ask for it; go on with targeted tests. Nothing was run.";
}

/** What a test file is named after (`foo` for foo.test.ts, foo.api.test.ts, test_foo.py, foo_test.go), or null when it is no test file. */
export function testStem(file: string): string | null {
  const name = basename(file);
  return TEST_JS.exec(name)?.[1] ?? TEST_PY_PREFIX.exec(name)?.[1] ?? TEST_SUFFIX.exec(name)?.[1] ?? null;
}

/** Every file under `root` (relative paths) that `keep` accepts. */
function listFiles(root: string, keep: (rel: string) => boolean, dir = ""): string[] {
  const out: string[] = [];
  for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
    const rel = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) out.push(...listFiles(root, keep, rel));
    } else if (keep(rel)) out.push(rel);
  }
  return out;
}

/** Every test file under `root` (relative paths), found by name. */
export const listTests = (root: string): string[] => listFiles(root, (rel) => testStem(rel) !== null);

/** Every JS/TS/Python module under `root` that is not a test (the modules a change can reach a test through). */
const listModules = (root: string): string[] => listFiles(root, (rel) => testStem(rel) === null && /\.(?:[cm]?[jt]sx?|py)$/.test(rel));

const stemOf = (file: string) => basename(file).replace(/\.[^.]+$/, "");

/** The folder (relative, "" for the project itself) of the nearest package that holds `file`. */
function packageDir(root: string, file: string): string {
  for (let d = dirname(file); d !== "." && d !== "/"; d = dirname(d)) {
    if (PACKAGE_MARKERS.some((m) => existsSync(join(root, d, m)))) return d;
  }
  return "";
}

export interface TestMapping {
  /**
   * Test files to run (relative to the root): the sorted direct ones first, then the "also run" ones, then up to
   * DEPTH2_MAX_TEST_FILES found through a module that imports a changed file. Never more than MAX_TEST_FILES unless the direct ones alone are.
   */
  tests: string[];
  /** Changed files that exist and are not tests: the ones the tests were looked up for. */
  sources: string[];
  /** One line naming the tests the cap left out and why; null when nothing was left out. */
  note: string | null;
}

/**
 * Maps changed files to tests: the changed tests themselves, tests named after a changed file, and tests that directly
 * import one (the specifier must resolve to the changed file). A test in a sub-package is picked only when a changed
 * file lives in that sub-package. Room left under the cap is filled with the checked-in "also run" tests (test.also.ts),
 * then a limited number of tests two imports away; what does not fit is named in `note`.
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
  const via: string[] = [];
  if (sources.length) {
    const abs = new Set(sources.map((s) => join(root, s)));
    const aliases = readAliases(root);
    for (const t of all) {
      if (!tests.has(t) && importedChanged(join(root, t), root, abs, aliases).length) tests.add(t);
    }
    const mids = new Set(importersOf(root, abs, listModules(root), aliases).map((m) => join(root, m)));
    if (mids.size) via.push(...importersOf(root, mids, all.filter((t) => !tests.has(t)), aliases));
  }
  const direct = [...tests].sort();
  const also = alsoRunFor(existing).filter((a) => existsSync(join(root, a.test)) && !tests.has(a.test));
  const alsoNames = also.map((a) => a.test);
  const via2 = via.filter((t) => !alsoNames.includes(t)).sort();
  const extra = [...alsoNames, ...via2.slice(0, DEPTH2_MAX_TEST_FILES)];
  const room = Math.max(0, MAX_TEST_FILES - direct.length);
  const reason = new Map<string, string>(also.map((a) => [a.test, `also run: ${a.why}, over the cap of ${MAX_TEST_FILES}`]));
  for (const t of via2) reason.set(t, `two imports away, over the ${DEPTH2_MAX_TEST_FILES} test budget for those`);
  for (const t of via2.slice(0, DEPTH2_MAX_TEST_FILES)) reason.set(t, `two imports away, over the cap of ${MAX_TEST_FILES}`);
  const dropped = [...extra.slice(room), ...via2.slice(DEPTH2_MAX_TEST_FILES)];
  const note = dropped.length && direct.length <= MAX_TEST_FILES
    ? `test: left out ${dropped.length} test file(s), run them by hand if the change needs them: ` + dropped.map((t) => `${t} (${reason.get(t)})`).join(", ")
    : null;
  return { tests: [...direct, ...extra.slice(0, room)], sources, note };
}
