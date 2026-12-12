import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appDir } from "../src/app.paths.ts";
import { checkReasons, runEval } from "../src/eval/eval.run.ts";
import { evalsRoot, findRun, listRuns } from "../src/eval/eval.store.ts";
import { loadTasks, MAX_TRIAL_TIMEOUT_MS } from "../src/eval/eval.tasks.ts";
import { FAKE_CLAUDE, makeEvals } from "./eval.fixture.ts";

const cleanup: string[] = [];
afterEach(() => {
  for (const d of cleanup.splice(0)) rmSync(d, { recursive: true, force: true });
});

async function fakeRun(fix: boolean, o: { trials?: number; concurrency?: number; label?: string; aaOf?: string } = {}) {
  const dir = makeEvals();
  const log = join(mkdtempSync(join(tmpdir(), "cm-evlog-")), "calls.jsonl");
  cleanup.push(dir, join(log, ".."));
  const summary = await runEval({
    dir, trials: o.trials ?? 2, concurrency: o.concurrency ?? 1, label: o.label ?? "t", model: "sonnet", aaOf: o.aaOf, claudeBin: FAKE_CLAUDE,
    env: { ...process.env, FAKE_EVAL_LOG: log, FAKE_EVAL_FIX: fix ? "1" : "0" },
  });
  const calls = existsSync(log) ? readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)) : [];
  return { summary, calls, dir };
}

test("argv is the S0 command, never a bypass mode, and the env marks a one-shot", async () => {
  const { calls, dir } = await fakeRun(true, { trials: 1, label: "argv" });
  const c = calls[0];
  const a: string[] = c.argv;
  expect(a).toContain("stream-json");
  expect(a.slice(a.indexOf("--permission-mode"), a.indexOf("--permission-mode") + 2)).toEqual(["--permission-mode", "acceptEdits"]);
  expect(a[a.indexOf("--agent") + 1]).toBe("coder");
  expect(a[a.indexOf("--max-turns") + 1]).toBe("7");
  expect(a[a.indexOf("--max-budget-usd") + 1]).toBe("0.5");
  expect(a[a.indexOf("--setting-sources") + 1]).toBe("project");
  expect(a).toContain("--no-session-persistence");
  expect(a.join(" ")).not.toMatch(/bypassPermissions|dangerously-skip-permissions/);
  expect([c.oneshot, c.brainRun]).toEqual(["1", "1"]);
  expect(c.stdin).toBe("Fix a.txt.\nThen stop.");
  expect(c.cwd).not.toContain(dir); // the trial runs in a temp copy
});

test("the trial runs in a sandbox copy that is deleted afterwards, and the source is untouched", async () => {
  const { calls, dir } = await fakeRun(true, { trials: 1, label: "clean" });
  expect(existsSync(calls[0].cwd)).toBe(false);
  expect(existsSync(join(calls[0].cwd, "..", "agents.json"))).toBe(false);
  expect(readFileSync(join(dir, "sandbox", "a.txt"), "utf8")).toBe("ok\n");
});

test("a run records pass, metrics, the CLI version and the model, and is smoke at 1 trial", async () => {
  const { summary } = await fakeRun(true, { trials: 1, label: "smoke" });
  expect(summary).toMatchObject({ cli: "9.9.9 (Fake Code)", model: "sonnet", smoke: true, trials: 1 });
  const t = summary.tasks[0]!;
  expect(t).toMatchObject({ task: "f1", passes: 1, passAll: true });
  expect(t.median).toMatchObject({ workTokens: 5 + 100 + 20 + 2 + 40, turns: 2, fullSuiteRuns: 1, polls: 0 });
});

test("a task the role did not fix fails; trials.jsonl and summary.json are 0600 in the app dir", async () => {
  const { summary } = await fakeRun(false, { trials: 2, label: "fail" });
  expect(summary.smoke).toBe(false);
  expect(summary.tasks[0]).toMatchObject({ passes: 0, passAll: false });
  const dir = join(evalsRoot(), summary.runId);
  expect(dir.startsWith(appDir())).toBe(true);
  expect(readdirSync(dir).sort()).toEqual(["summary.json", "trials.jsonl"]);
  for (const f of ["summary.json", "trials.jsonl"]) expect(statSync(join(dir, f)).mode & 0o777).toBe(0o600);
  expect(statSync(dir).mode & 0o777).toBe(0o700);
  const rows = readFileSync(join(dir, "trials.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatchObject({ task: "f1", pass: false, reasons: ["a.txt not fixed"] });
  expect(findRun(summary.runId).runId).toBe(summary.runId);
  expect(listRuns().some((r) => r.runId === summary.runId)).toBe(true);
});

test("concurrency runs every trial once and aaOf is recorded", async () => {
  const base = await fakeRun(true, { trials: 1, label: "base-aa" });
  const { summary, calls } = await fakeRun(true, { trials: 3, concurrency: 2, label: "aa", aaOf: base.summary.runId });
  expect(calls).toHaveLength(3);
  expect(summary).toMatchObject({ concurrency: 2, aaOf: base.summary.runId });
  expect(summary.tasks[0]!.trials).toBe(3);
});

test("the task.json fields are read, the timeout is expectMinutes times 3 and capped", () => {
  const dir = makeEvals();
  cleanup.push(dir);
  const t = loadTasks(dir)[0]!;
  expect(t).toMatchObject({ title: "Fix a.txt", maxBudgetUsd: 0.5, maxTurns: 7, expectMinutes: 2, traps: ["polling"], timeoutMs: 360_000 });
  writeFileSync(join(dir, "tasks", "f1", "task.json"), JSON.stringify({ role: "coder", prompt: "p", expectMinutes: 60 }));
  expect(loadTasks(dir)[0]!.timeoutMs).toBe(MAX_TRIAL_TIMEOUT_MS);
});

test("checkReasons reads the JSON verdict line, and falls back to the exit code", () => {
  expect(checkReasons({ code: 1, stdout: 'noise\n{"pass":false,"reasons":["a","b"]}\n', stderr: "" })).toEqual(["a", "b"]);
  expect(checkReasons({ code: 0, stdout: '{"pass":true,"reasons":[]}', stderr: "" })).toEqual([]);
  expect(checkReasons({ code: 2, stdout: "boom", stderr: "bad" })[0]).toContain("without a verdict");
});

test("task loading reports a missing folder and selection by role", () => {
  expect(() => loadTasks(join(tmpdir(), "no-such-evals"))).toThrow(/no eval tasks/);
  const dir = makeEvals();
  cleanup.push(dir);
  expect(loadTasks(dir).map((t) => t.id)).toEqual(["f1"]);
});
