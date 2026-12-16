import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { allowFull } from "../testing/test.full.ts";
import { execPlan, timeoutMs } from "../testing/test.exec.ts";
import { changedFiles, gitRoot } from "../testing/test.git.ts";
import { withTestRunSlot } from "../testing/test.governor.ts";
import { breadthProblem, mapTests } from "../testing/test.map.ts";
import { buildPlan, detectRunner } from "../testing/test.runner.ts";
import type { Command } from "./command.types.ts";
import { usageError } from "./command.usage.ts";

const USAGE = `Usage: claude-manager test <mode>

  test --changed [--timeout <min>]
      Run only the tests for what changed since the branch point: the changed tests, the tests named after a changed
      file, and the tests that import one. Nothing maps: nothing runs. Never the full suite.
  test --full --owner-approved "<why, 10+ chars>" [--timeout <min>]
      The whole suite. Refused unless CI=true or the owner said yes to "May I run the full suite? Reason: ..."

Runs niced, under a timeout (15 min), one at a time per machine; a busy or low-memory machine makes it wait, then refuse.
Detects bun, vitest, jest, pytest or go from the project.

Examples:
  claude-manager test --changed
  claude-manager test --full --owner-approved "release check the owner asked for"`;

const OPTIONS = {
  changed: { type: "boolean", default: false },
  full: { type: "boolean", default: false },
  "owner-approved": { type: "string" },
  timeout: { type: "string" },
} as const;

async function run(args: string[]): Promise<number> {
  const { values: v, positionals } = parseArgs({ args, allowPositionals: true, options: OPTIONS });
  if (positionals.length || v.changed === v.full) throw usageError("test", "give exactly one of --changed or --full", USAGE);
  const limit = timeoutMs(v.timeout);
  const root = await gitRoot(process.cwd());
  const runner = detectRunner(root);

  if (v.full) {
    const how = allowFull(root, v["owner-approved"]);
    console.log(`test: full suite allowed (${how === "ci" ? "CI" : "owner approved, recorded in the decision log"})`);
    return withTestRunSlot({ project: root }, () => execPlan(buildPlan(runner, root, [], [], true), root, limit));
  }

  const { tests, sources, note } = mapTests(root, await changedFiles(root));
  if (note) console.log(note);
  if (!tests.length) {
    console.log(`test: no tests map to the ${sources.length} changed source file(s); nothing to run (the full suite is not a fallback)`);
    return 0;
  }
  const tooBroad = breadthProblem(tests.length);
  if (tooBroad) throw new CliError(tooBroad);
  console.log(`test: ${tests.length} test file(s) for the changes:\n${tests.map((t) => `  ${t}`).join("\n")}`);
  return withTestRunSlot({ project: root }, () => execPlan(buildPlan(runner, root, tests, sources), root, limit));
}

export const testCommand: Command = {
  name: "test",
  summary: "Run only the tests for what changed (--changed); the full suite needs CI or the owner",
  usage: USAGE,
  run: (args) =>
    run(args).catch((err: unknown) => {
      if (err instanceof CliError) throw err;
      throw new CliError(`test: ${(err as Error).message}`, 1, "server");
    }),
};
