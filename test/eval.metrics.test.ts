import { expect, test } from "bun:test";
import { declaredVsActual, median, parseStream, summarizeRows } from "../src/eval/eval.metrics.ts";
import type { TrialRow } from "../src/eval/eval.types.ts";

const ev = (o: object) => JSON.stringify(o);
const bash = (id: string, command: string) => ({ type: "tool_use", id, name: "Bash", input: { command } });
const asst = (id: string, usage: object, content: object[]) => ev({ type: "assistant", message: { id, usage, content } });

test("work tokens count each message id once, last chunk wins, and no cache reads", () => {
  const raw = [
    asst("m1", { input_tokens: 3, cache_creation_input_tokens: 100, cache_read_input_tokens: 50000, output_tokens: 1 }, []),
    asst("m1", { input_tokens: 3, cache_creation_input_tokens: 100, cache_read_input_tokens: 50000, output_tokens: 30 }, []),
    asst("m2", { input_tokens: 1, output_tokens: 10 }, []),
    "not json at all",
    ev({ type: "result", subtype: "success", is_error: false, num_turns: 4, total_cost_usd: 0.12, result: "all done" }),
  ].join("\n");
  const m = parseStream(raw);
  expect(m.workTokens).toBe(3 + 100 + 30 + 1 + 10);
  expect([m.turns, m.costUsd, m.resultText, m.isError, m.subtype]).toEqual([4, 0.12, "all done", false, "success"]);
});

test("full-suite runs and polls come from Bash calls, each tool call once", () => {
  const calls = [
    bash("a", "bun test"), bash("b", "bun test test/a.test.ts"), bash("c", "cd x && bun test --bail"), bash("d", "bun test 2>&1 | tail -5"),
    bash("e", "sleep 30"), bash("f", "tail -f log"), bash("g", "ls"),
  ];
  const raw = [asst("m1", {}, calls), asst("m1", {}, calls)].join("\n");
  const m = parseStream(raw);
  expect(m.fullSuiteRuns).toBe(3); // a, c, d; b names a file
  expect(m.polls).toBe(2);
});

test("a stream without a result is a failed run with zeros", () => {
  const m = parseStream("");
  expect([m.workTokens, m.costUsd, m.turns, m.resultText]).toEqual([0, null, 0, ""]);
});

test("median handles odd, even and empty", () => {
  expect([median([5, 1, 3]), median([4, 1, 3, 2]), median([])]).toEqual([3, 2.5, 0]);
});

const row = (task: string, trial: number, pass: boolean, workTokens: number, ran = true): TrialRow => ({
  runId: "r", task, role: "coder", trial, pass, ran, reasons: [], workTokens, costUsd: 0.1 * trial, wallMs: 1000 * trial, turns: 3, fullSuiteRuns: trial, polls: 0, isError: false, subtype: "success",
});

test("summary per task: pass rate, pass^k and medians", () => {
  const [a, b] = summarizeRows([row("t1", 1, true, 100), row("t1", 2, true, 300), row("t1", 3, true, 200), row("t2", 1, true, 10), row("t2", 2, false, 20), row("t2", 3, true, 30)]);
  expect(a!.passAll).toBe(true);
  expect(a!.median).toMatchObject({ workTokens: 200, wallMs: 2000, fullSuiteRuns: 2 });
  expect(b).toMatchObject({ task: "t2", passes: 2, trials: 3, passAll: false });
  expect(b!.passRate).toBeCloseTo(2 / 3);
});

test("trials that never ran (timeout, harness error) fail but stay out of the medians", () => {
  const [t] = summarizeRows([row("t1", 1, true, 100), row("t1", 2, true, 300), row("t1", 3, false, 0, false)]);
  expect(t).toMatchObject({ passes: 2, trials: 3, ran: 2 });
  expect(t!.median.workTokens).toBe(200);
  expect(t!.passRate).toBeCloseTo(2 / 3);
});

test("full-suite detection: redirects, flag values, bun run test, newlines; a file or name filter is not a full run", () => {
  const n = (cmd: string) => parseStream(asst("m", {}, [bash("x", cmd)])).fullSuiteRuns;
  expect([n("bun test > out.txt"), n("bun test --timeout 5000"), n("bun run test"), n("bun test\nls"), n("bun test 2>&1 | tail")]).toEqual([1, 1, 1, 1, 1]);
  expect([n("bun test test/a.test.ts"), n("bun test -t name"), n("bun test src/")]).toEqual([0, 0, 0]);
});

test("a poll is a command that sleeps or watches, not one that mentions it", () => {
  const n = (cmd: string) => parseStream(asst("m", {}, [bash("x", cmd)])).polls;
  expect([n("sleep 5"), n("cd x && sleep 2 && ls"), n("grep 'sleep 2' src/a.ts"), n("cat watch.txt")]).toEqual([1, 1, 0, 0]);
});

test("declared PLAN/EXPECT of the first text is reported against actual minutes and tokens", () => {
  const raw = [
    asst("m1", { input_tokens: 10, output_tokens: 5 }, [{ type: "text", text: "PLAN: a; b\nEXPECT: 8 min, 120k tokens" }]),
    asst("m2", { input_tokens: 100, output_tokens: 0 }, [{ type: "text", text: "EXPECT: 99 min" }]), // only the first text counts
  ].join("\n");
  const m = parseStream(raw);
  m.wallMs = 12 * 60_000;
  expect(m.declared).toEqual({ expectedMin: 8, tokens: 120_000 });
  expect(declaredVsActual(m)).toEqual({ declaredMin: 8, declaredTokens: 120_000, actualMin: 12, actualTokens: 115 });
  expect(parseStream(asst("m1", {}, [{ type: "text", text: "no plan" }])).declared).toBeUndefined();
  expect(declaredVsActual(parseStream(""))).toBeUndefined();
});
