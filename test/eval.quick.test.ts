import { afterEach, expect, test } from "bun:test";
import { cpSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { evalCommand } from "../src/commands/eval.command.ts";
import { compareRuns } from "../src/eval/eval.compare.ts";
import { ESTIMATE_CONFIRM_USD, estimateRun, etaSeconds, renderEstimate } from "../src/eval/eval.estimate.ts";
import { runEval } from "../src/eval/eval.run.ts";
import { startRun, writeSummary } from "../src/eval/eval.store.ts";
import { loadTasks, selectTasks } from "../src/eval/eval.tasks.ts";
import { FAKE_CLAUDE, makeEvals, summaryOf } from "./eval.fixture.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** An evals folder with the fixture task copied to the given ids, each with its own role and quick flag. */
function evalsWith(tasks: { id: string; role: string; quick?: boolean }[]): string {
  const dir = makeEvals();
  dirs.push(dir);
  for (const t of tasks) {
    cpSync(join(dir, "tasks", "f1"), join(dir, "tasks", t.id), { recursive: true });
    writeFileSync(join(dir, "tasks", t.id, "task.json"), JSON.stringify({ id: t.id, role: t.role, title: t.id, prompt: "Fix a.txt", maxBudgetUsd: 1, expectMinutes: 1, ...(t.quick ? { quick: true } : {}) }));
  }
  rmSync(join(dir, "tasks", "f1"), { recursive: true });
  return dir;
}

async function capture(args: string[]): Promise<{ code: number; lines: string[] }> {
  const lines: string[] = [];
  const log = console.log;
  console.log = (m: string) => void lines.push(String(m));
  try {
    return { code: await evalCommand.run(args), lines };
  } finally {
    console.log = log;
  }
}

test("quick takes the flagged task of each role, or the first one when none is flagged", () => {
  const dir = evalsWith([{ id: "a1", role: "coder" }, { id: "a2", role: "coder", quick: true }, { id: "b1", role: "tester" }, { id: "b2", role: "tester" }]);
  const all = loadTasks(dir);
  expect(selectTasks(all, { quick: true }).map((t) => t.id)).toEqual(["a2", "b1"]);
  expect(selectTasks(all, { quick: true, role: "tester" }).map((t) => t.id)).toEqual(["b1"]);
  expect(selectTasks(all, {}).length).toBe(4);
});

test("etaSeconds is the median trial time times the rounds left over the concurrency", () => {
  expect(etaSeconds([10_000, 20_000, 30_000], 4, 2)).toBe(40);
  expect(etaSeconds([], 4, 2)).toBe(0);
});

test("progress is reported after every trial with done, total and an ETA", async () => {
  const dir = evalsWith([{ id: "p1", role: "coder" }]);
  const seen: { done: number; total: number; etaS: number; task: string }[] = [];
  const s = await runEval({ dir, trials: 3, concurrency: 2, label: "prog", model: "sonnet", claudeBin: FAKE_CLAUDE, env: { ...process.env, FAKE_EVAL_FIX: "1" }, onProgress: (p) => seen.push(p) });
  expect(seen.map((p) => [p.done, p.total, p.task])).toEqual([[1, 3, "p1"], [2, 3, "p1"], [3, 3, "p1"]]);
  expect(seen[2]!.etaS).toBe(0);
  expect(s.concurrency).toBe(2);
  expect(s.tasks[0]!.passes).toBe(3);
});

test("quick run through the command: [expect] once, [progress] lines the shell parser takes, a quick label", async () => {
  const dir = evalsWith([{ id: "q1", role: "coder" }, { id: "q2", role: "tester" }, { id: "q3", role: "tester", quick: true }]);
  const keep = { bin: process.env.CLAUDE_MANAGER_CLAUDE_BIN, fix: process.env.FAKE_EVAL_FIX };
  process.env.CLAUDE_MANAGER_CLAUDE_BIN = FAKE_CLAUDE;
  process.env.FAKE_EVAL_FIX = "1";
  try {
    const { code, lines } = await capture(["run", "--quick", "--dir", dir, "--label", "qcmd"]);
    expect(code).toBe(0);
    expect(lines.filter((l) => /^\[expect\] \d+s$/.test(l))).toHaveLength(1);
    const progress = lines.filter((l) => l.startsWith("[progress]"));
    expect(progress.map((l) => /^\[progress\] (\d+)\/(\d+)(?: eta (\d+)s)?(?: (.*))?$/.exec(l)?.slice(1, 3))).toEqual([["1", "2"], ["2", "2"]]);
    expect(lines.at(-1)).toMatch(/quick: indicative only/);
  } finally {
    if (keep.bin === undefined) delete process.env.CLAUDE_MANAGER_CLAUDE_BIN;
    else process.env.CLAUDE_MANAGER_CLAUDE_BIN = keep.bin;
    if (keep.fix === undefined) delete process.env.FAKE_EVAL_FIX;
    else process.env.FAKE_EVAL_FIX = keep.fix;
  }
});

test("quick runs compare with quick runs only, labelled indicative", () => {
  const quick = (id: string, tokens: number) => ({ ...summaryOf(id, { tokens, trials: 1 }), quick: true as const });
  const c = compareRuns(quick("qa", 1000), quick("qb", 900));
  expect(c.warnings.join(" ")).toContain("quick runs");
  expect(c.tasks[0]!.delta.workTokens).toBeCloseTo(-0.1);
  expect(() => compareRuns(quick("qa", 1), summaryOf("full", { tokens: 1 }))).toThrow(/never compared with each other/);
  expect(() => compareRuns(summaryOf("full", { tokens: 1 }), quick("qa", 1))).toThrow(/never compared/);
});

function seed(id: string, task: string, role: string, costUsd: number) {
  const s = summaryOf(id, { tokens: 1000 });
  s.tasks = [{ ...s.tasks[0]!, task, role, median: { ...s.tasks[0]!.median, workTokens: 50_000, costUsd, wallMs: 60_000 } }];
  startRun(id);
  writeSummary(s);
}

test("the estimate comes from the newest past run of each task, over the concurrency; unknown tasks use a budget share", () => {
  const id = `est${Date.now()}`;
  seed(`${id}-a`, `${id}-x`, "coder", 0.5);
  const dir = evalsWith([{ id: `${id}-x`, role: "coder" }, { id: `${id}-y`, role: "tester" }]);
  const tasks = loadTasks(dir);
  const e = estimateRun(tasks, 3, 2);
  expect(e.runs).toBe(6);
  expect(e.workTokens).toBe(150_000);
  expect(e.costUsd).toBeCloseTo(0.5 * 3 + 1 * 0.25 * 3);
  expect(e.unknown).toEqual([`${id}-y`]);
  expect(e.wallS).toBe((60 * 3 + 60 * 3) / 2);
  expect(renderEstimate(e)).toContain("no past run of");
});

test("--estimate prints and stops; a full run over the threshold needs --yes", async () => {
  const id = `gate${Date.now()}`;
  seed(`${id}-a`, `${id}-x`, "coder", 2);
  seed(`${id}-b`, `${id}-y`, "tester", 2);
  const dir = evalsWith([{ id: `${id}-x`, role: "coder" }, { id: `${id}-y`, role: "tester" }]);
  const est = await capture(["run", "--dir", dir, "--trials", "3", "--estimate"]);
  expect(est.code).toBe(0);
  expect(est.lines).toHaveLength(1);
  expect(est.lines[0]).toMatch(/^estimate: 6 trials, ~300k work tokens, ~\$12\.00/);
  await expect(capture(["run", "--dir", dir, "--trials", "3"])).rejects.toThrow(new RegExp(`over \\$${ESTIMATE_CONFIRM_USD}.*--yes`));
});

test("--quick refuses a conflicting --trials", async () => {
  const dir = evalsWith([{ id: "z1", role: "coder" }]);
  await expect(capture(["run", "--quick", "--trials", "3", "--dir", dir])).rejects.toThrow(/--quick runs 1 trial/);
});

test("a single-role run with many trials is gated on its estimate too", async () => {
  const id = `solo${Date.now()}`;
  seed(`${id}-a`, `${id}-x`, "coder", 1);
  const dir = evalsWith([{ id: `${id}-x`, role: "coder" }]);
  await expect(capture(["run", "--dir", dir, "--trials", "5"])).rejects.toThrow(/over \$3.*--yes/);
  const cheap = await capture(["run", "--dir", dir, "--trials", "2", "--estimate"]);
  expect(cheap.lines[0]).toMatch(/^estimate: 2 trials/);
});
