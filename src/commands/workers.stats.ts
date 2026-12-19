import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { hostRoleStats, rangeText } from "../host/workers.stats.ts";

// `claude-manager workers stats`: how long a worker run really takes, per role, from the last 14 days of finished runs.

export const STATS_USAGE = `Usage: claude-manager workers stats [--json]

Typical worker run time per role (median and p90 of the finished runs of the last 14 days on this host, read from the
terminal ledgers; no host needed). Use it for time estimates: give a range from these numbers, never a guess.`;

export interface StatsDeps { out?: (text: string) => void; now?: number; dir?: string }

/** Runs `workers stats`; returns the exit code. */
export function runWorkersStats(args: string[], deps: StatsDeps = {}): number {
  const { values, positionals } = parseArgs({ args, options: { json: { type: "boolean", default: false } }, allowPositionals: true });
  if (positionals.length) throw new CliError(STATS_USAGE);
  const out = deps.out ?? ((t: string) => void console.log(t));
  const rows = hostRoleStats(deps.now, deps.dir, (l) => console.error(l));
  if (values.json) out(JSON.stringify(rows));
  else if (!rows.length) out("no finished worker runs in the last 14 days: no data, do not guess a duration");
  else for (const r of rows) out(`${r.role}: ${rangeText(r)} (${r.runs} runs)`);
  return 0;
}
