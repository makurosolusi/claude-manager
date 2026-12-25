import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appendRun, makeRunDir, maskArgs, readRuns, RUNS_MAX_BYTES, runsDir, runsLog, savedMarks, saveMark, sweepRuns, WORK_TTL_MS, type RunLine } from "../src/toolbox/toolbox.runs.ts";
import { useTempHome } from "./test.home.ts";

const ctx = useTempHome();
const line = (runId: string, over: Partial<RunLine> = {}): RunLine => ({ at: new Date().toISOString(), runId, phase: "start", id: "t1", version: 1, ...over });

test("arguments are kept masked and short", () => {
  const masked = maskArgs(["--token", `${"ghp_"}${"A1b2".repeat(9)}`, "x".repeat(900)]);
  expect(masked).not.toContain("A1b2A1b2");
  expect(masked.length).toBeLessThanOrEqual(500);
});

test("over the size limit the older half goes, the newest stays", () => {
  const count = Math.ceil(RUNS_MAX_BYTES / 500) + 5;
  for (let i = 0; i < count; i++) appendRun(line(String(i), { args: "x".repeat(600) }));
  expect(statSync(runsLog()).size).toBeLessThanOrEqual(RUNS_MAX_BYTES);
  const ids = readRuns().map((r) => Number(r.runId));
  expect(ids.at(-1)).toBe(count - 1);
  expect(ids[0]).toBeGreaterThan(0);
});

test("a mark that cannot be read now is logged and left out, a damaged one is empty", () => {
  const [good, locked, damaged] = ["good", "locked", "damaged"].map((n) => makeRunDir(n)) as [string, string, string];
  saveMark(good, "m-good");
  saveMark(locked, "m-locked");
  chmodSync(join(locked, readdirSync(locked)[0]!), 0o000);
  mkdirSync(join(damaged, readdirSync(good)[0]!));
  const log: string[] = [];
  expect([...savedMarks((l) => void log.push(l))].sort()).toEqual([["damaged", ""], ["good", "m-good"]]);
  expect(log).toHaveLength(2);
});

test("the sweep removes code at once and folders after a day, and follows no link", () => {
  const outside = join(ctx.home, "outside");
  mkdirSync(join(outside, "tool"), { recursive: true });
  writeFileSync(join(outside, "tool", "keep"), "k");
  const [fresh, old, busy] = ["fresh", "old", "busy"].map((n) => {
    const dir = makeRunDir(n);
    mkdirSync(join(dir, "tool"));
    mkdirSync(join(dir, "work"));
    symlinkSync(outside, join(dir, "work", "link"));
    return dir;
  }) as [string, string, string];
  const past = (Date.now() - WORK_TTL_MS - 1000) / 1000;
  utimesSync(old, past, past);
  symlinkSync(outside, join(runsDir(), "linked"));
  sweepRuns(new Set(["busy"]));
  expect([existsSync(join(fresh, "tool")), existsSync(join(fresh, "work"))]).toEqual([false, true]);
  expect(existsSync(old)).toBe(false);
  expect(existsSync(join(busy, "tool"))).toBe(true);
  expect(existsSync(join(outside, "tool", "keep"))).toBe(true);
});
