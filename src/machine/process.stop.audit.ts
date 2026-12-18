import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { appendAudit } from "../commands/hook.audit.ts";
import { policyAuditFilePath } from "../policy/policy.paths.ts";
import type { StopWho } from "./process.stop.ts";

const DETAIL_MAX = 400;

/** One audit line for an attempt to stop a process: who, pid, the (masked) command and the result, refusals included. Returns an error text, or null. */
export function auditStop(who: StopWho, pid: number, command: string, outcome: string, now = new Date()): string | null {
  try {
    mkdirSync(dirname(policyAuditFilePath()), { recursive: true });
  } catch (err) {
    return `audit append failed (${(err as NodeJS.ErrnoException).code ?? (err as Error).name})`;
  }
  const denied = outcome.startsWith("refused");
  return appendAudit({
    ts: now.toISOString(), session_id: who.id, agent_id: null, role: who.agent ? "manager" : "owner", tool: "claude-manager", cap: "machine",
    decision: denied ? "deny" : "allow", rule: "process-stop", mode: null,
    detail: { command: `pid ${Number.isInteger(pid) ? pid : "-"} ${command} -> ${outcome}`.slice(0, DETAIL_MAX) },
  });
}
