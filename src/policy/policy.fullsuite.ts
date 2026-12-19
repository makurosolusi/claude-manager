import { isAbsolute, join, resolve } from "node:path";
import { inCi } from "../testing/test.full.ts";
import { baseName, type Call, shellCalls } from "./policy.shell.ts";
import { listTestFiles, TEST_SCOPE_REASON, TEST_SCOPE_RULE, testScope } from "./policy.testscope.ts";
import type { HookInput, PolicyEnv, PolicyFs, PolicyResult } from "./policy.types.ts";

// The full test suite runs only in CI or on the owner's order (owner rule; `claude-manager test --full` has its own gate,
// test.full.ts). The hook denies a raw full run: `bun test` with no file, folder or name filter, and `bun run test` /
// `npm test` whose package.json script is one. A targeted `bun test <files>` stays allowed. Hook fast path: light
// imports, and package.json is read only when a call runs a `test` script. A seat belt: a script file is not followed.
// A broad run (a whole folder, a catch-all, too many files, the CI shard runner, a no-argument non-bun test script) is
// denied the same way, under its own rule (policy.testscope.ts).

export const FULL_SUITE_RULE = "test:full-suite";
export const FULL_SUITE_REASON = "Full test suite refused: it runs only in CI or on the owner's order. Run targeted tests " +
  "(`bun test <files>` or `claude-manager test --changed`), or ask the owner: \"May I run the full suite? Reason: <why>\".";

const SHELLS = ["Bash", "Monitor", "PowerShell"];
/** `bun test` options that take a separate value (the value is not a path filter). */
const VALUE_FLAGS = new Set([
  "--timeout", "--rerun-each", "--retry", "--seed", "--preload", "-r", "--require", "--import", "--coverage-reporter", "--coverage-dir",
  "--reporter", "--reporter-outfile", "--max-concurrency", "--path-ignore-patterns", "--config", "-c", "--env-file", "--tsconfig-override",
  "--cwd", "--define", "-d", "--loader", "-l", "--conditions",
]);
/** A test-name filter narrows the run: allowed like a path. */
const NAME_FILTERS = ["-t", "--test-name-pattern"];
const RUNNERS = ["npm", "pnpm", "yarn"];
/** A `test` script that runs another `test` script is followed this deep. */
const MAX_SCRIPT_DEPTH = 2;
/** `cd`s followed in one command; later ones keep the folder (a hostile `cd a && cd a && …` stays fast). */
const MAX_CDS = 32;
/** A wrapper's own words before the runner: a duration or option (`to.sh 280 bun test`, `gtimeout -s KILL 300 bun test`). */
const WRAPPER_WORD = /^(?:-\S*|\d+(?:\.\d+)?[smhd]?)$/;

/** The path targets of `bun test` arguments, and whether a test-name filter narrows the run. */
function targetsOf(args: string[]): { targets: string[]; named: boolean } {
  const targets: string[] = [];
  let named = false;
  for (let n = 0; n < args.length; n++) {
    const w = args[n]!;
    if (NAME_FILTERS.includes(w)) [named, n] = [true, n + 1];
    else if (NAME_FILTERS.some((f) => w.startsWith(`${f}=`))) named = true;
    else if (VALUE_FLAGS.has(w)) n++;
    else if (!w.startsWith("-")) targets.push(w);
  }
  return { targets, named };
}

/** The CI shard runner: every test file, split for parallel jobs. */
const SHARD_RUNNER = "test.shard.ts";
/** What a test run covers: the whole suite, a broad slice, a narrow one; null when the call runs no test. */
type Verdict = "full" | "broad" | "narrow" | null;
/** Each folder's test files, listed once per hook call. */
type Lists = Map<string, string[]>;

/** Where the runner word starts: 0, or after a timeout-style wrapper and its numbers; -1 when the call runs no test runner. */
function runnerAt(argv: string[]): number {
  const k = argv.findIndex((w) => baseName(w) === "bun" || RUNNERS.includes(baseName(w)));
  if (k <= 0) return k;
  const between = argv.slice(1, k);
  return between.some((w) => /^\d/.test(w)) && between.every((w) => WRAPPER_WORD.test(w)) ? k : -1;
}

/** The package.json `test` script in `dir`, or null. */
function testScript(fs: PolicyFs, dir: string): string | null {
  const text = fs.readText(join(dir, "package.json"));
  if (text === null) return null;
  try {
    const script = (JSON.parse(text) as { scripts?: Record<string, unknown> } | null)?.scripts?.test;
    return typeof script === "string" ? script : null;
  } catch {
    return null; // a broken package.json runs no script either; nothing to judge
  }
}

/** What one call from `dir` runs. */
function verdictOf(argv: string[], dir: string, fs: PolicyFs, depth: number, lists: Lists): Verdict {
  const k = runnerAt(argv);
  if (k < 0) return null;
  const a = argv.slice(k);
  const name = baseName(a[0]!);
  let n = 1;
  if (name === "bun") while (a[n]?.startsWith("-")) n += a[n] === "--cwd" ? 2 : 1;
  const verb = a[n];
  if (name === "bun" && baseName((verb === "run" ? a[n + 1] : verb) ?? "") === SHARD_RUNNER) return "broad";
  if (name === "bun" && verb === "test") {
    const { targets, named } = targetsOf(a.slice(n + 1));
    if (!targets.length && !named) return "full";
    return testScope(targets, dir, () => lists.get(dir) ?? lists.set(dir, listTestFiles(dir)).get(dir)!);
  }
  const script = verb === "test" || (name === "npm" && verb === "t") ? n + 1 : (verb === "run" || verb === "run-script") && a[n + 1] === "test" ? n + 2 : -1;
  if (script < 0 || depth >= MAX_SCRIPT_DEPTH) return null;
  const text = testScript(fs, dir);
  if (text === null) return null;
  // Extra words go to the script's last command, as the runner passes them.
  const words = a.slice(script).filter((w, i) => i > 0 || w !== "--");
  const extra = words.map((w) => `'${w.replaceAll("'", "'\\''")}'`);
  // A test script with no `bun test` in it (another runner or script) and no arguments runs that runner's whole suite.
  return verdictOfCalls(shellCalls([text, ...extra].join(" ")), dir, fs, depth + 1, lists) ?? (words.length ? null : "broad");
}

/** The widest run of any call; `cd <dir>` moves where the next call's package.json and test files are read. */
function verdictOfCalls(calls: Call[], dir: string, fs: PolicyFs, depth: number, lists: Lists): Verdict {
  let at = dir;
  let cds = 0;
  let narrow = false;
  for (const c of calls) {
    if (c.argv[0] === "cd") {
      if (c.argv[1] && !c.argv[1].startsWith("~") && c.argv[1] !== "-" && cds++ < MAX_CDS) at = resolve(at, c.argv[1]);
      continue;
    }
    const v = verdictOf(c.argv, at, fs, depth, lists);
    if (v === "full" || v === "broad") return v;
    narrow ||= v === "narrow";
  }
  return narrow ? "narrow" : null;
}

/** The deny for a shell call that runs the full suite, or a broad slice of it, outside CI, or null. Manager and worker sessions alike. */
export function fullSuiteDeny(input: HookInput, row: string, fs: PolicyFs, env: PolicyEnv): PolicyResult | null {
  const tool = typeof input.tool_name === "string" ? input.tool_name : "";
  const ti = input.tool_input && typeof input.tool_input === "object" ? (input.tool_input as Record<string, unknown>) : {};
  if (!SHELLS.includes(tool) || typeof ti.command !== "string" || inCi({ CI: env.CI })) return null;
  const cwd = typeof input.cwd === "string" && isAbsolute(input.cwd) ? input.cwd : env.CLAUDE_PROJECT_DIR ?? "/";
  const v = verdictOfCalls(shellCalls(ti.command, tool === "PowerShell" ? "ps" : "sh"), cwd, fs, 0, new Map());
  if (v === "full") return { decision: "deny", row, cap: "test", rule: FULL_SUITE_RULE, reason: FULL_SUITE_REASON };
  return v === "broad" ? { decision: "deny", row, cap: "test", rule: TEST_SCOPE_RULE, reason: TEST_SCOPE_REASON } : null;
}
