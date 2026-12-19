import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { TRACK_WINDOW } from "../verify/verify.track.ts";
import { hostRoleStats, rangeText, type StatsOpts, trackStats, trackText } from "../workers/workers.stats.ts";

// `claude-manager workers stats`: how long a worker run really takes, per role, from the last 14 days of finished runs,
// and how often each role and model's reports held up when checked.

export const STATS_USAGE = `Usage: claude-manager workers stats [--project <dir>] [--json]

Typical worker run time per role (median and p90 of the finished runs of the last 14 days, measured from Claude Code's
subagent transcripts, so workers of every manager count; no host needed). --project keeps only runs started in that
directory or below it. Use it for time estimates: give a range from these numbers, never a guess.
Then report accuracy per role and model: the share of its last ${TRACK_WINDOW} checked reports with no wrong claim
(all projects). --json prints {"runs": [...], "track": [...]}.`;

export interface StatsDeps extends Pick<StatsOpts, "now" | "root"> { out?: (text: string) => void }

/** Runs `workers stats`; returns the exit code. */
export function runWorkersStats(args: string[], deps: StatsDeps = {}): number {
  const { values, positionals } = parseArgs({
    args,
    options: { json: { type: "boolean", default: false }, project: { type: "string" } },
    allowPositionals: true,
  });
  if (positionals.length) throw new CliError(STATS_USAGE);
  const out = deps.out ?? ((t: string) => void console.log(t));
  const rows = hostRoleStats({ now: deps.now, root: deps.root, project: values.project, log: (l) => console.error(l) });
  const track = trackStats();
  if (values.json) {
    out(JSON.stringify({ runs: rows, track }));
    return 0;
  }
  if (!rows.length) out("no finished worker runs in the last 14 days: no data, do not guess a duration");
  else for (const r of rows) out(`${r.role}: ${rangeText(r)} (${r.runs} runs)`);
  if (track.length) out(`Report accuracy (checked claims, last ${TRACK_WINDOW} reports per role and model):`);
  for (const t of track) out(`  ${trackText(t)}`);
  return 0;
}
