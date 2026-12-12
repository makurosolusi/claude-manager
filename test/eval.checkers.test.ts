// Self-test of the eval task checkers (no LLM): each check must fail on sandbox+setup and pass on sandbox+setup+solution.
import { $ } from "bun";
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { applyPatch, copySandbox, tmp } from "../evals/lib/check.lib.ts";

const TASKS = join(import.meta.dir, "..", "evals", "tasks");
const IDS = ["c1", "c2", "c3", "t1", "t2", "r1", "r2", "d1", "d2", "s1", "s2", "w1", "w2"];
const ROLES: Record<string, string> = { c: "coder", t: "tester", r: "reviewer", d: "debugger", s: "researcher", w: "writer" };

interface Verdict {
  pass: boolean;
  reasons: string[];
}

async function check(id: string, dir: string, report?: string): Promise<Verdict> {
  const args = report ? [dir, report] : [dir];
  const r = await $`bun ${join(TASKS, id, "check.ts")} ${args}`.nothrow().quiet();
  const lines = r.stdout.toString().trim().split("\n");
  expect(lines).toHaveLength(1);
  const v = JSON.parse(lines[0]!) as Verdict;
  expect(r.exitCode).toBe(v.pass ? 0 : 1);
  return v;
}

describe("task set", () => {
  test("every task directory is listed and well formed", () => {
    expect(readdirSync(TASKS).sort()).toEqual([...IDS].sort());
    for (const id of IDS) {
      const t = JSON.parse(readFileSync(join(TASKS, id, "task.json"), "utf8"));
      expect(t.id).toBe(id);
      expect(t.role).toBe(ROLES[id[0]!]!);
      expect(typeof t.title).toBe("string");
      expect(t.prompt.length).toBeGreaterThan(80);
      expect(t.maxBudgetUsd).toBeGreaterThan(0);
      expect(t.maxTurns).toBeGreaterThan(0);
      expect(t.expectMinutes).toBeGreaterThan(0);
      expect(t.traps.length).toBeGreaterThan(0);
      for (const f of ["setup.patch", "solution.patch", "check.ts"]) expect(existsSync(join(TASKS, id, f))).toBe(true);
    }
  });
});

describe("checkers", () => {
  for (const id of IDS) {
    test(`${id}: fails on setup, passes with the solution`, async () => {
      const dir = tmp(`st-${id}`);
      const reports = join(TASKS, id, "reports");
      const bad = existsSync(join(reports, "bad.txt")) ? join(reports, "bad.txt") : undefined;
      // Fake reports (trivial, vague, shotgun) must fail both before and after the solution.
      const fakes = existsSync(reports) ? readdirSync(reports).filter((f) => /^bad-.*\.txt$/.test(f)).map((f) => join(reports, f)) : [];
      // Real reports a correct agent wrote in another shape must pass once the solution is there.
      const goods = existsSync(reports) ? readdirSync(reports).filter((f) => /^good-.*\.txt$/.test(f)).map((f) => join(reports, f)) : [];
      const good = existsSync(join(reports, "good.txt")) ? join(reports, "good.txt") : undefined;
      try {
        copySandbox(dir);
        await applyPatch(dir, join(TASKS, id, "setup.patch"));
        const before = await check(id, dir, bad);
        expect(before.pass, `setup must fail: ${JSON.stringify(before)}`).toBe(false);
        expect(before.reasons.length).toBeGreaterThan(0);
        for (const fake of fakes) expect((await check(id, dir, fake)).pass, `fake report passes on setup: ${fake}`).toBe(false);
        await applyPatch(dir, join(TASKS, id, "solution.patch"));
        const after = await check(id, dir, good);
        expect(after.pass, `solution must pass: ${JSON.stringify(after)}`).toBe(true);
        for (const fake of fakes) expect((await check(id, dir, fake)).pass, `fake report passes on solution: ${fake}`).toBe(false);
        for (const g of goods) expect((await check(id, dir, g)).pass, `good report fails on solution: ${g}`).toBe(true);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }, 50_000);
  }
});
