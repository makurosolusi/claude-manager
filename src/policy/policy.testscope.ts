import { type Dirent, readdirSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";

// The owner's rule: tests run only on the changed feature or the bug. `bun test` targets that are a whole folder or a
// catch-all, or that reach more than MAX_TEST_FILES test files, are a broad run (policy.fullsuite.ts denies it outside CI).
// Hook fast path: node built-ins only; the folder is walked once per call, bounded, and only when a test run names targets.

export const TEST_SCOPE_RULE = "test:scope";
/** More test files than this in one run is not a feature's tests. */
export const MAX_TEST_FILES = 60;
export const TEST_SCOPE_REASON = "Broad test run refused (owner rule: tests run only on the changed feature or the bug). " +
  "Name the test files of the feature you changed, or the bug's test (`bun test test/<feature>.test.ts`, or a narrow prefix like " +
  `\`test/web.dock\`). A whole folder (test, src, .), \`**\`, the CI shard runner, or more than ${MAX_TEST_FILES} test files is refused; ` +
  "a full run is CI's or the owner's (`claude-manager test --full`).";

/** Targets that name a whole tree, whatever it holds. */
const CATCH_ALL = new Set(["", "test", "tests", "src", "spec", "__tests__"]);
/** Bun's test file names: `*.test.*`, `*_test.*`, `*.spec.*`, `*_spec.*`. */
const TEST_FILE = /[._](?:test|spec)\.[cm]?[jt]sx?$/;
const SKIP_DIRS = new Set(["node_modules"]);
const MAX_DEPTH = 10;
/** Directory entries read per walk: a huge tree is judged by what was seen. */
const MAX_ENTRIES = 20_000;

/** Test files under `dir`, as `/`-separated paths relative to it. */
export function listTestFiles(dir: string): string[] {
  const out: string[] = [];
  let seen = 0;
  const walk = (abs: string, rel: string, depth: number) => {
    let entries: Dirent[];
    try {
      entries = readdirSync(abs, { withFileTypes: true });
    } catch {
      return; // an unreadable or missing folder holds no test files we could count
    }
    for (const e of entries) {
      if (++seen > MAX_ENTRIES) return;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (depth < MAX_DEPTH && !e.name.startsWith(".") && !SKIP_DIRS.has(e.name)) walk(join(abs, e.name), r, depth + 1);
      } else if (TEST_FILE.test(e.name)) out.push(r);
    }
  };
  walk(dir, "", 0);
  return out;
}

/** A shell glob as a whole-path regex (`*` and `?` stay inside one folder). */
const globRe = (g: string) =>
  new RegExp(`^${g.replace(/[.+^${}()|\\]/g, "\\$&").replaceAll("*", "[^/]*").replaceAll("?", "[^/]")}$`);

/** A target as bun sees it from `dir`: relative, no `./` in front, no `/` behind. */
function normal(target: string, dir: string): string {
  let t = (isAbsolute(target) ? relative(dir, target) : target).replaceAll("\\", "/");
  while (t.startsWith("./")) t = t.slice(2);
  return t.replace(/\/+$/, "");
}

/**
 * "broad" when `bun test` targets are a catch-all or reach more than MAX_TEST_FILES test files under `dir`; else "narrow".
 * No targets with a name filter (`-t`) loads every file. `files` lists the folder's test files (called at most once).
 */
export function testScope(targets: string[], dir: string, files: () => string[]): "broad" | "narrow" {
  const norm = [...new Set(targets.map((t) => normal(t, dir)))];
  if (norm.some((t) => CATCH_ALL.has(t) || t.includes("**") || /^(?:\.\.?\/?)+$/.test(t))) return "broad";
  const all = files();
  if (all.length <= MAX_TEST_FILES) return "narrow";
  if (!norm.length) return "broad";
  const hit = new Set<string>();
  for (const t of norm) {
    const re = /[*?[]/.test(t) ? globRe(t) : null;
    for (const f of all) if (re ? re.test(f) : f.includes(t)) hit.add(f);
    if (hit.size > MAX_TEST_FILES) return "broad";
  }
  return "narrow";
}
