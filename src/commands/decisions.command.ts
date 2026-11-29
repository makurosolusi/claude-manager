import { parseArgs } from "node:util";
import { CliError } from "../cli.error.ts";
import { stripAnsi } from "../host/pty.process.ts";
import { appendDecision, DECISIONS, DEFAULT_LIMIT, readDecisions, RISKS, type Decision, type DecisionRecord } from "../policy/decisions.log.ts";
import type { Command } from "./command.types.ts";

const USAGE = `Usage: claude-manager decisions <subcommand>

  decisions add --worker <row> --decision <${DECISIONS.join("|")}>
                --reason "<why, 10+ chars>" --risk <${RISKS.join("|")}>
                --reversible yes|no --outside-project yes|no --secrets yes|no [--summary "<what it runs>"]
      Record a manager decision on a worker's permission need (append-only)
  decisions list [--project] [--decision <d>] [--limit ${DEFAULT_LIMIT}]
      Newest decisions first; --project keeps this directory's only`;

const yesNo = (flag: string, v: string | undefined): boolean => {
  if (v === "yes") return true;
  if (v === "no") return false;
  throw new CliError(`--${flag} must be yes or no\n${USAGE}`);
};

/**
 * Who records, from this process's own env only (no flag picks it): the host manager's id when the host started this
 * session, and the Claude Code session running the shell (`interactive` outside one). The hook makes a worker's
 * `decisions add`, and setting the host variable by hand, host control.
 */
const actor = () => {
  const managerId = process.env.CLAUDE_MANAGER_HOST_SESSION;
  const sessionId = process.env.CLAUDE_CODE_SESSION_ID || "interactive";
  return managerId ? { managerId, sessionId } : { sessionId };
};

function addCmd(rest: string[]): number {
  const { values: v } = parseArgs({
    args: rest,
    options: {
      worker: { type: "string" }, decision: { type: "string" }, reason: { type: "string" }, risk: { type: "string" },
      reversible: { type: "string" }, "outside-project": { type: "string" }, secrets: { type: "string" }, summary: { type: "string" },
      note: { type: "string" },
    },
  });
  const rec = appendDecision({
    project: process.cwd(), ...actor(), worker: v.worker, decision: v.decision, reason: v.reason, summary: v.summary,
    riskCheck: {
      reversible: yesNo("reversible", v.reversible), outsideProject: yesNo("outside-project", v["outside-project"]),
      touchesSecrets: yesNo("secrets", v.secrets), risk: v.risk, ...(v.note ? { note: v.note } : {}),
    },
  });
  console.log(`recorded ${rec.decision} for ${rec.worker} (${rec.id})`);
  return 0;
}

/** One terminal-safe line: escape sequences and control characters dropped, newlines and tabs collapsed. */
const oneLine = (s: string) => stripAnsi(s).replace(/[\x7f-\x9f]/g, "").replace(/\s+/g, " ").trim();
const cell = (raw: string, w: number) => {
  const s = oneLine(raw);
  return s.length > w ? `${s.slice(0, w - 1)}…` : s.padEnd(w);
};
const row = (r: DecisionRecord) =>
  [cell(r.at.slice(0, 16).replace("T", " "), 16), cell(r.decision, 18), cell(r.worker, 12), cell(r.riskCheck.risk, 6),
    cell(r.summary ?? "—", 40), oneLine(r.reason)].join("  ");

function listCmd(rest: string[]): number {
  const { values: v } = parseArgs({
    args: rest, options: { project: { type: "boolean", default: false }, decision: { type: "string" }, limit: { type: "string" } },
  });
  const limit = v.limit === undefined ? DEFAULT_LIMIT : Number(v.limit);
  if (!Number.isInteger(limit) || limit < 1) throw new CliError("--limit must be a positive whole number");
  if (v.decision !== undefined && !DECISIONS.includes(v.decision as Decision)) throw new CliError(`--decision must be one of: ${DECISIONS.join(", ")}`);
  const { items } = readDecisions({ limit, decision: v.decision as Decision | undefined, ...(v.project ? { project: process.cwd() } : {}) });
  if (!items.length) return console.log("no manager decisions yet"), 0;
  console.log(["WHEN (UTC)      ", cell("DECISION", 18), cell("WORKER", 12), "RISK  ", cell("WHAT", 40), "REASON"].join("  "));
  for (const r of items) console.log(row(r));
  return 0;
}

export const decisionsCommand: Command = {
  name: "decisions",
  summary: "Record and list manager decisions on worker permissions",
  usage: USAGE,
  run(args) {
    const [sub, ...rest] = args;
    if (sub === "add") return addCmd(rest);
    if (sub === "list") return listCmd(rest);
    throw new CliError(sub ? `unknown decisions subcommand "${sub}"\n${USAGE}` : USAGE);
  },
};
