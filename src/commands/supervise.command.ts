import { parseArgs } from "node:util";
import { reportRows, reportText, readWaste } from "../supervise/waste.report.ts";
import type { Command } from "./command.types.ts";
import { usageError } from "./command.usage.ts";

const USAGE = `Usage: claude-manager supervise <subcommand>

  supervise report [--day <date>] [--json]   (date = YYYY-MM-DD) tokens spent and wasted by workers that ended that (UTC) day, per project and role

The host watches each worker's work tokens (input + cache creation + output, cache reads not counted) against a budget for
its role: past 1x the manager is alerted, past 2x the worker is told to stop and report STATUS PARTIAL (never one with an
unsafe command open). Waste = a command run again with no edit in between. The report is also sent as a notification
after UTC midnight.

Examples:
  claude-manager supervise report
  claude-manager supervise report --day 2026-12-12 --json`;

const OPTIONS = { day: { type: "string" }, json: { type: "boolean", default: false } } as const;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const today = () => new Date().toISOString().slice(0, 10);

export const superviseCommand: Command = {
  name: "supervise",
  summary: "Show worker token and waste reports",
  usage: USAGE,
  run(args) {
    const [sub, ...rest] = args;
    if (!sub || sub === "help" || sub === "--help") return console.log(USAGE), 0;
    if (sub !== "report") throw usageError("supervise", `unknown subcommand "${sub}"`, USAGE);
    const { values, positionals } = parseArgs({ args: rest, options: OPTIONS, allowPositionals: true });
    if (positionals.length) throw usageError("supervise report", `unexpected argument "${positionals[0]}"`, USAGE);
    const day = values.day ?? today();
    if (!DAY_RE.test(day)) throw usageError("supervise report", `bad day "${day}"`, USAGE);
    const lines = readWaste(day);
    console.log(values.json ? JSON.stringify(reportRows(lines)) : reportText(day, lines));
    return 0;
  },
};
