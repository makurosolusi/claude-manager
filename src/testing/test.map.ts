import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

/** Directories never searched for tests: dependencies, VCS data and build output. */
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "out", "coverage", ".venv", "venv", "__pycache__", ".next", "target", "vendor"]);
const TEST_JS = /^(.*)\.(?:test|spec)\.[cm]?[jt]sx?$/;
const TEST_PY_PREFIX = /^test_(.+)\.py$/;
const TEST_SUFFIX = /^(.+)_test\.(?:py|go)$/;
const SOURCE_EXT = /\.(?:[cm]?[jt]sx?|py|go)$/;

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

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const stemOf = (file: string) => basename(file).replace(/\.[^.]+$/, "");

/** The name other files import `file` by: its basename, or the folder for an `index`/`__init__`/`mod` module. */
function importName(file: string): string {
  const stem = stemOf(file);
  if (stem !== "index" && stem !== "__init__") return stem;
  return basename(file.replace(/\/[^/]+$/, "")) || stem;
}

/** A plain text match: a JS import path ending in the module name, or a python import naming it. */
function importsModule(text: string, name: string): boolean {
  const n = escape(name);
  const js = new RegExp(`["'](?:[^"'\\n]*/)?${n}(?:\\.[a-z]+)?["']`);
  const py = new RegExp(`^\\s*(?:from|import)\\s+[\\w.]*\\b${n}\\b`, "m");
  return js.test(text) || py.test(text);
}

export interface TestMapping {
  /** Test files to run (relative to the root), sorted. */
  tests: string[];
  /** Changed files that exist and are not tests: the ones the tests were looked up for. */
  sources: string[];
}

/** Maps changed files to tests: the changed tests, same-name tests, and tests that import a changed module. */
export function mapTests(root: string, changed: string[]): TestMapping {
  const existing = changed.filter((f) => existsSync(join(root, f)));
  const tests = new Set(existing.filter((f) => testStem(f) !== null));
  const sources = existing.filter((f) => testStem(f) === null && SOURCE_EXT.test(f));
  const all = listTests(root);
  const stems = new Map(sources.map((s) => [s, stemOf(s)]));
  for (const t of all) {
    const ts = testStem(t)!;
    if ([...stems.values()].some((s) => ts === s || ts.startsWith(`${s}.`))) tests.add(t);
  }
  const names = sources.map(importName);
  if (names.length) {
    for (const t of all) {
      if (tests.has(t)) continue;
      const text = readFileSync(join(root, t), "utf8");
      if (names.some((n) => importsModule(text, n))) tests.add(t);
    }
  }
  return { tests: [...tests].sort(), sources };
}
