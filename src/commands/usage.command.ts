import { parseArgs } from "node:util";
import { type CliDeps, jsonErrors } from "../control/control.cli.ts";
import { USAGE_BY, usageReport, type UsageReport } from "../control/usage.report.ts";
import { openDb } from "../db/db.schema.ts";
import type { UsageRow } from "../db/stats.repository.ts";
import { CliError } from "../cli.error.ts";
import type { Command } from "./command.types.ts";

const USAGE = `Usage: claude-manager usage [--project <dir>] [--session <id>] [--agent <name>] [--model <model-id>] [--since <7d|24h|today|date>] [--by <${USAGE_BY.join("|")}>] [--all-projects] [--limit <n>] [--json]

Tokens (input, output, cache read and write), requests, estimated cost and the top consumers, from the same data and
functions as the dashboard, after importing new transcript lines. Without options: this project, last 30 days.

Options:
  --project <dir>      A project folder, with everything under it (default: this one)
  --session <id>       One session (a unique start of its id is enough)
  --agent <name>       One agent (main = your own session)
  --model <model-id>   One model
  --since <7d|24h|today|date>
                       Only requests since then (default: 30d)
  --by <${USAGE_BY.join("|")}>
                       Group rows (default: model)
  --all-projects       Every project
  --limit <n>          Max rows (default: 20)
  --json               {"ok":true,"total":...,"rows":...,"top":...,"freshness":...}

Costs are estimates at API list prices, not your bill.`;

const tok = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n));
const cells = (r: Omit<UsageRow, "key">) => [String(r.requests), tok(r.input), tok(r.output), tok(r.cache_read), tok(r.cache_write), `$${r.cost_usd.toFixed(2)}${r.unpriced ? ` (${r.unpriced} unpriced)` : ""}`];

export function usageText(r: UsageReport): string {
  const all = [["", "requests", "input", "output", "cache read", "cache write", "cost"], ...r.rows.map((x) => [x.key, ...cells(x)]), ["total", ...cells(r.total)]];
  const widths = all[0]!.map((_, i) => Math.max(...all.map((row) => row[i]!.length)));
  const table = all.map((row) => row.map((c, i) => (i === 0 ? c.padEnd(widths[i]!) : c.padStart(widths[i]!))).join("  "));
  const top = Object.entries(r.top).flatMap(([dim, rows]) => (rows[0] ? [`top ${dim}: ${rows.map((x) => `${x.key} $${x.cost_usd.toFixed(2)}`).join(", ")}`] : []));
  const f = r.freshness;
  return [
    `${r.scope.project ?? "all projects"} since ${r.scope.since}, ${r.total.sessions} session(s)`,
    ...(r.total.requests ? table : ["no requests"]), ...top,
    r.estimate,
    f.syncError ? `Not fresh: the import failed (${f.syncError}); last request ${f.lastRequestAt ?? "unknown"}.` : `Fresh: imported ${f.syncedAt}; last request ${f.lastRequestAt ?? "none"}.`,
  ].join("\n");
}

/** Runs `claude-manager usage ...`; returns the exit code. */
export async function runUsage(args: string[], deps: CliDeps & { cwd?: string } = {}): Promise<number> {
  const out = deps.out ?? ((t: string) => void console.log(t));
  return jsonErrors(args.includes("--json"), out, async () => {
    const str = { type: "string" } as const;
    let v;
    try {
      v = parseArgs({ args, options: { project: str, session: str, agent: str, model: str, since: str, by: str, limit: str, "all-projects": { type: "boolean" }, json: { type: "boolean", default: false } } }).values;
    } catch (err) {
      throw new CliError(`usage: ${(err as Error).message}\n\n${USAGE}`, 2);
    }
    const db = openDb();
    try {
      const { json, limit, "all-projects": allProjects, ...q } = v;
      const r = await usageReport(db, { ...q, allProjects, ...(limit === undefined ? {} : { limit: Number(limit) }) }, { cwd: deps.cwd });
      out(json ? JSON.stringify(r) : usageText(r));
      return 0;
    } finally {
      db.close();
    }
  });
}

export const usageCommand: Command = { name: "usage", summary: "Tokens, requests and estimated cost of this project (or any part of it)", usage: USAGE, run: (args) => runUsage(args) };
