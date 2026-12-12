import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunSummary } from "../src/eval/eval.types.ts";

export const FAKE_CLAUDE = join(import.meta.dir, "fixtures", "fake-claude.eval.ts");

const SETUP_PATCH = `diff --git a/a.txt b/a.txt
--- a/a.txt
+++ b/a.txt
@@ -1 +1 @@
-ok
+broken
`;
const CHECK = `// test-only checker: passes when the role left "fixed" in a.txt
import { readFileSync } from "node:fs";
const ok = readFileSync(process.argv[2] + "/a.txt", "utf8").trim() === "fixed";
console.log(JSON.stringify({ pass: ok, reasons: ok ? [] : ["a.txt not fixed"] }));
process.exit(ok ? 0 : 1);
`;

/** A tiny evals folder: a sandbox with a.txt, and one task `f1` for role `coder`. */
export function makeEvals(): string {
  const dir = mkdtempSync(join(tmpdir(), "cm-evals-"));
  mkdirSync(join(dir, "sandbox"));
  writeFileSync(join(dir, "sandbox", "a.txt"), "ok\n");
  const t = join(dir, "tasks", "f1");
  mkdirSync(t, { recursive: true });
  writeFileSync(join(t, "task.json"), JSON.stringify({ id: "f1", role: "coder", title: "Fix a.txt", prompt: "Fix a.txt.\nThen stop.", maxBudgetUsd: 0.5, maxTurns: 7, expectMinutes: 2, traps: ["polling"] }));
  writeFileSync(join(t, "setup.patch"), SETUP_PATCH);
  writeFileSync(join(t, "check.ts"), CHECK);
  return dir;
}

/** A summary with one task, for compare tests. */
export function summaryOf(runId: string, o: { tokens: number; trials?: number; concurrency?: number; aaOf?: string; wallMs?: number; passes?: number; fullSuiteRuns?: number; model?: string; cli?: string }): RunSummary {
  const trials = o.trials ?? 3;
  const passes = o.passes ?? trials;
  return {
    runId, label: runId, at: "2026-12-12T00:00:00Z", cli: o.cli ?? "9.9.9", model: o.model ?? "sonnet", trials, concurrency: o.concurrency ?? 1, smoke: trials < 2, ...(o.aaOf ? { aaOf: o.aaOf } : {}),
    tasks: [{ task: "f1", role: "coder", trials, passes, ran: trials, passRate: passes / trials, passAll: passes === trials, median: { workTokens: o.tokens, costUsd: 0.1, wallMs: o.wallMs ?? 1000, turns: 5, fullSuiteRuns: o.fullSuiteRuns ?? 1, polls: 0 } }],
  };
}
