import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AnalyticsSummaryLine } from "../src/web/components/tasks.analytics.tsx";
import { RolesTable } from "../src/web/components/tasks.analytics.table.tsx";
import { groupRoles, humanMin, summaryOf } from "../src/web/lib/tasks.analytics.ts";
import type { RoleStats, TaskAnalytics, TaskCost } from "../src/tasks/tasks.types.ts";

const role = (r: string, model: string | null, runs: number, verified: number, over: Partial<RoleStats> = {}): RoleStats =>
  ({ role: r, model, runs, verified, failed: runs - verified, bounced: 0, successPct: runs ? (100 * verified) / runs : null, avgTokens: 1000, avgMin: 10, ...over });
const task = (id: number, over: Partial<TaskCost> = {}): TaskCost => ({ id, title: `Task ${id}`, status: "done", estMin: null, runs: 1, workMin: 30, wallMin: 40, tokens: 5000, bounces: 0, ...over });

test("roles are grouped with their models nested, run-weighted, most runs first; 0-run rows are dropped", () => {
  const g = groupRoles([
    role("coder", "opus", 3, 3, { avgMin: 20, avgTokens: 3000 }), role("tester", "haiku", 1, 0), role("coder", "sonnet", 1, 0, { avgMin: 0, avgTokens: 1000 }),
    role("reviewer", "opus", 0, 0), role("coder", "fable", 0, 0),
  ]);
  expect(g.map((r) => r.role)).toEqual(["coder", "tester"]);
  const coder = g[0]!;
  expect(coder.models.map((m) => [m.model, m.runs])).toEqual([["opus", 3], ["sonnet", 1]]);
  expect([coder.runs, coder.verified, coder.successPct, coder.avgMin, coder.avgTokens]).toEqual([4, 3, 75, 15, 2500]);
});

test("the summary sums tasks, bounces, work and tokens; unknown sums stay unknown, not 0", () => {
  const a: TaskAnalytics = { since: 0, roles: [role("coder", "opus", 4, 3)], tasks: [task(1, { bounces: 2 }), task(2, { workMin: null, tokens: null })] };
  expect(summaryOf(a)).toEqual({ tasks: 2, bounces: 2, runs: 4, successPct: 75, workMin: 30, tokens: 5000 });
  expect(summaryOf({ since: 0, roles: [], tasks: [task(3, { workMin: null, tokens: null })] })).toMatchObject({ successPct: null, workMin: null, tokens: null });
});

test("times read as a person says them", () => {
  expect([null, 0.4, 7, 60, 65, 1440, 1500, 3000].map(humanMin)).toEqual(["—", "<1m", "7m", "1h", "1h 5m", "1d", "1d 1h", "2d 2h"]);
});

test("the strip is one collapsed line with Details, no table; the role table hides 0-run roles", () => {
  const a: TaskAnalytics = { since: 0, roles: [role("coder", "opus", 2, 1), role("ghost", "opus", 0, 0)], tasks: [task(1, { workMin: 125 })] };
  const strip = renderToStaticMarkup(createElement(AnalyticsSummaryLine, { a, onDetails: () => {} }));
  expect(strip).toContain("Last 7 days");
  expect(strip).toContain("1 task<");
  expect(strip).toContain("1 of 2 runs passed"); // D36: counts, not "50% success over 2 runs"
  expect(strip).toContain("2h 5m work");
  expect(strip).toContain(">Details</button>");
  expect(strip).not.toContain("<table");
  const table = renderToStaticMarkup(createElement(RolesTable, { roles: groupRoles(a.roles) }));
  expect(table).toContain("coder");
  expect(table).not.toContain("ghost");
});
