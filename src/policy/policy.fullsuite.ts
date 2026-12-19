import { isAbsolute, join, resolve } from "node:path";
import { inCi } from "../testing/test.full.ts";
import { baseName, type Call, shellCalls } from "./policy.shell.ts";
import type { HookInput, PolicyEnv, PolicyFs, PolicyResult } from "./policy.types.ts";

// The full test suite runs only in CI or on the owner's order (owner rule; `claude-manager test --full` has its own gate,
// test.full.ts). The hook denies a raw full run: `bun test` with no file, folder or name filter, and `bun run test` /
// `npm test` whose package.json script is one. A targeted `bun test <files>` stays allowed. Hook fast path: light
// imports, and package.json is read only when a call runs a `test` script. A seat belt: a script file is not followed.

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

/** True when `bun test` arguments name no file, folder or name filter. */
function noTarget(args: string[]): boolean {
  for (let n = 0; n < args.length; n++) {
    const w = args[n]!;
    if (NAME_FILTERS.includes(w) || NAME_FILTERS.some((f) => w.startsWith(`${f}=`))) return false;
    if (VALUE_FLAGS.has(w)) n++;
    else if (!w.startsWith("-")) return false;
  }
  return true;
}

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

/** True when one call runs the whole suite from `dir`. */
function fullRun(argv: string[], dir: string, fs: PolicyFs, depth: number): boolean {
  const k = runnerAt(argv);
  if (k < 0) return false;
  const a = argv.slice(k);
  const name = baseName(a[0]!);
  let n = 1;
  if (name === "bun") while (a[n]?.startsWith("-")) n += a[n] === "--cwd" ? 2 : 1;
  const verb = a[n];
  if (name === "bun" && verb === "test") return noTarget(a.slice(n + 1));
  const script = verb === "test" || (name === "npm" && verb === "t") ? n + 1 : (verb === "run" || verb === "run-script") && a[n + 1] === "test" ? n + 2 : -1;
  if (script < 0 || depth >= MAX_SCRIPT_DEPTH) return false;
  const text = testScript(fs, dir);
  if (text === null) return false;
  // Extra words go to the script's last command, as the runner passes them.
  const extra = a.slice(script).filter((w, i) => i > 0 || w !== "--").map((w) => `'${w.replaceAll("'", "'\\''")}'`);
  return runsFullSuite(shellCalls([text, ...extra].join(" ")), dir, fs, depth + 1);
}

/** True when any call runs the whole suite; `cd <dir>` moves where the next call's package.json is read. */
function runsFullSuite(calls: Call[], dir: string, fs: PolicyFs, depth: number): boolean {
  let at = dir;
  let cds = 0;
  for (const c of calls) {
    if (c.argv[0] === "cd") {
      if (c.argv[1] && !c.argv[1].startsWith("~") && c.argv[1] !== "-" && cds++ < MAX_CDS) at = resolve(at, c.argv[1]);
    }
    else if (fullRun(c.argv, at, fs, depth)) return true;
  }
  return false;
}

/** The deny for a shell call that runs the full test suite outside CI, or null. Manager and worker sessions alike. */
export function fullSuiteDeny(input: HookInput, row: string, fs: PolicyFs, env: PolicyEnv): PolicyResult | null {
  const tool = typeof input.tool_name === "string" ? input.tool_name : "";
  const ti = input.tool_input && typeof input.tool_input === "object" ? (input.tool_input as Record<string, unknown>) : {};
  if (!SHELLS.includes(tool) || typeof ti.command !== "string" || inCi({ CI: env.CI })) return null;
  const cwd = typeof input.cwd === "string" && isAbsolute(input.cwd) ? input.cwd : env.CLAUDE_PROJECT_DIR ?? "/";
  if (!runsFullSuite(shellCalls(ti.command, tool === "PowerShell" ? "ps" : "sh"), cwd, fs, 0)) return null;
  return { decision: "deny", row, cap: "test", rule: FULL_SUITE_RULE, reason: FULL_SUITE_REASON };
}
