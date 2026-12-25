import { join } from "node:path";
import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { callerOf } from "../control/control.caller.ts";
import { modelFamily } from "../verify/verify.risk.ts";
import { markVerified } from "../verify/verify.ok.ts";
import { findRecord, listRecords, verifyDir, verifyKeys } from "../verify/verify.store.ts";
import type { ReportRecord } from "../verify/verify.types.ts";
import type { Command } from "./command.types.ts";
import { usageError } from "./command.usage.ts";

const USAGE = `Usage: claude-manager verify <subcommand>

  verify list [--open] [--json]   worker reports checked for this manager (every manager from your own terminal), newest first
  verify show <id> [--json]       one report: its label, each claim with its evidence, the risk, and the full report file
  verify ok <id> --by me --evidence <text>
                                  record that you checked the report yourself (the command and its result); clears it from the gate

A hook checks each worker's claims (tests, build, fixed, commit) against the worker's own transcript. A report that
needs the manager's own check stays open until the manager reads the diff, runs the check, gets a review by another
model, or writes [unverified <id>]. A report that changed a screen also stays open until a picture of it was opened
(by the manager, or by a reviewer or tester whose brief has the id); a diff, a test run or \`verify ok\` does not count.

Examples:
  claude-manager verify list --open
  claude-manager verify list --json
  claude-manager verify ok r-1a2b3c4d --by me --evidence "bun test test/auth.test.ts: 12 pass"`;

/** Most reports `verify list` prints. */
export const VERIFY_LIST_MAX = 50;
const OPTIONS = { open: { type: "boolean", default: false }, json: { type: "boolean", default: false }, by: { type: "string" }, evidence: { type: "string" } } as const;

const isOpen = (r: ReportRecord) => r.need === "verify" && !r.resolved;
const state = (r: ReportRecord) => (r.resolved ? `cleared: ${r.resolved.how}` : isOpen(r) ? "open" : "ok");
const row = (r: ReportRecord) =>
  `${r.rid}  ${(r.status ?? "-").padEnd(7)} ${`${r.role}/${r.model ? modelFamily(r.model) : "?"}`.padEnd(18)} risk ${r.risk.level.padEnd(4)} ${state(r).padEnd(18)} ${r.at.slice(0, 16)}`;

function list(open: boolean, json: boolean): number {
  const caller = callerOf();
  const keys = caller.agent ? (caller.id ? [caller.id] : []) : verifyKeys();
  const all = keys.flatMap(listRecords).filter((r) => !open || isOpen(r)).sort((a, b) => b.at.localeCompare(a.at)).slice(0, VERIFY_LIST_MAX);
  console.log(json ? JSON.stringify(all) : all.map(row).join("\n") || (open ? "No open reports." : "No reports."));
  return 0;
}

function show(id: string, json: boolean): number {
  const r = findRecord(id.toLowerCase());
  if (!r) throw new CliError(`no worker report ${id}; list them with: claude-manager verify list`, 1, "not_found");
  if (json) return console.log(JSON.stringify(r)), 0;
  const lines = [
    r.label,
    `status ${r.status ?? "none"} · ${state(r)} · ${r.role} (${r.model || "model unknown"}) · ${r.at}`,
    `risk ${r.risk.level}${r.risk.reasons.length ? `: ${r.risk.reasons.join(", ")}` : ""}${r.spot ? " · spot check" : ""}`,
    ...r.checks.map((c) => `  ${c.verdict.padEnd(12)} ${c.claim.kind} "${c.claim.text}"${c.why ? ` (${c.why})` : ""}${c.evidence ? ` · ran: ${c.evidence.cmd.slice(0, 80)} exit ${c.evidence.exit ?? "?"}` : ""}`),
    ...(r.files.length ? [`files: ${r.files.join(", ")}`] : []),
    ...(r.commits.length ? [`commits: ${r.commits.join(", ")}`] : []),
    `report: ${r.shape.overflow ?? join(verifyDir(r.key), `${r.rid}.report.md`)} (${r.shape.chars} chars)`,
  ];
  console.log(lines.join("\n"));
  return 0;
}

export const verifyCommand: Command = {
  name: "verify",
  summary: "Show worker reports checked against their transcripts",
  usage: USAGE,
  run(args) {
    const [sub, ...rest] = args;
    if (!sub || sub === "help" || sub === "--help") return console.log(USAGE), 0;
    const { values, positionals } = parseArgs({ args: rest, options: OPTIONS, allowPositionals: true });
    if (sub === "list") {
      if (positionals.length) throw usageError("verify list", `unexpected argument "${positionals[0]}"`, USAGE);
      return list(values.open, values.json);
    }
    if (sub === "show") {
      if (positionals.length !== 1) throw usageError("verify show", "expected one report id", USAGE);
      return show(positionals[0]!, values.json);
    }
    if (sub === "ok") {
      if (positionals.length !== 1) throw usageError("verify ok", "expected one report id", USAGE);
      if (values.by !== "me") throw usageError("verify ok", "--by me is required (you vouch for the check)", USAGE);
      if (!values.evidence?.trim()) throw usageError("verify ok", '--evidence "<command and result>" is required', USAGE);
      const caller = callerOf();
      const r = markVerified(positionals[0]!, values.evidence, caller.agent ? (caller.id ?? "") : null);
      if (!r.resolved) return console.log(`${r.rid}: your check is noted; still open until you look at a screenshot of the changed screen`), 0;
      return console.log(`${r.rid} cleared: checked by you (${r.resolved.ref})`), 0;
    }
    throw usageError("verify", `unknown subcommand "${sub}"`, USAGE);
  },
};
