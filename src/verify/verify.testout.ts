import type { Evidence } from "./verify.types.ts";

// Test-runner summaries in a tool result: bun, jest, vitest, pytest and go. Pure text in, counts out. A run whose
// summary was cut off parses as null; the caller then falls back to the exit code.

type Counts = NonNullable<Evidence["tests"]>;

const num = (s: string | undefined) => (s === undefined ? 0 : Number(s));
const last = <T>(list: T[]): T | undefined => list[list.length - 1];

/** `{ skip }` only when something was skipped, so runs without skips keep their old shape. */
const skipOf = (n: string | undefined): { skip?: number } => (num(n) > 0 ? { skip: num(n) } : {});

/** Counts from one summary line such as "Tests: 1 failed, 2 skipped, 5 passed, 8 total"; null without a "passed" or "failed" count. */
function lineCounts(line: string): Pick<Counts, "pass" | "fail" | "skip"> | null {
  const pass = /(\d+) passed/.exec(line)?.[1];
  const fail = /(\d+) failed/.exec(line)?.[1];
  if (pass === undefined && fail === undefined) return null;
  return { pass: num(pass), fail: num(fail), ...skipOf(/(\d+) skipped/.exec(line)?.[1]) };
}

/** The last summary line of a runner (a log of several runs ends with the latest). */
const lastLine = (text: string, re: RegExp): string | undefined => last(text.split("\n").filter((l) => re.test(l)));

/**
 * The newest test summary in `text`, or null when none is recognised. Several runners can appear in one output (a
 * monorepo script); the first runner in this order that matches wins, using its last summary.
 */
export function parseTestOutput(text: string): Counts | null {
  const bun = last([...text.matchAll(/(\d+) pass\s*\n(?:\s*(\d+) skip\s*\n)?(?:\s*\d+ todo\s*\n)?\s*(\d+) fail/g)]);
  if (bun) return { runner: "bun", pass: num(bun[1]), fail: num(bun[3]), ...skipOf(bun[2]) };
  for (const [runner, re] of [["jest", /^\s*Tests:\s/], ["vitest", /^\s*Tests\s{2,}\S/], ["pytest", /^=+ .*\b(passed|failed)\b.* =+\s*$/]] as const) {
    const line = lastLine(text, re);
    const c = line && lineCounts(line);
    if (c) return { runner, ...c };
  }
  const ok = text.match(/^ok\s+\S+\s+[\d.]+s/gm)?.length ?? 0;
  const fail = text.match(/^(--- )?FAIL\b/gm)?.length ?? 0;
  return ok + fail > 0 ? { runner: "go", pass: ok, fail } : null;
}

/** A command that runs tests, by its first words (`cd x &&` and env assignments stripped). */
export const TEST_COMMAND = /^(?:bun (?:run )?test|bunx? (?:--bun )?(?:vitest|jest)|npx (?:vitest|jest)|npm (?:run )?test|pnpm (?:run )?test|yarn test|vitest|jest|pytest|python3? -m pytest|go test|cargo test)\b/;

/** `cmd` without leading `cd dir &&` hops and `VAR=value` assignments, whitespace collapsed. */
export function normalizeCommand(cmd: string): string {
  let c = cmd.replace(/\s+/g, " ").trim();
  for (;;) {
    const next = c.replace(/^cd \S+ ?&& ?/, "").replace(/^(?:[A-Z_][A-Z0-9_]*=\S* )+/, "");
    if (next === c) return c;
    c = next;
  }
}

/** True when `cmd` starts a test run. */
export const isTestCommand = (cmd: string): boolean => TEST_COMMAND.test(normalizeCommand(cmd));
