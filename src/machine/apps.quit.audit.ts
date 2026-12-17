import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { appendAudit } from "../commands/hook.audit.ts";
import { policyAuditFilePath } from "../policy/policy.paths.ts";

/** Who asked, as the guard knows it: an agent's id is recorded for a refused attempt. */
export interface QuitWho { agent: boolean; id: string | null }

const DETAIL_MAX = 120;
// Only identifiers go in: never window titles, never arguments.
const ident = (v: unknown) => (typeof v === "string" && /^[A-Za-z0-9_.-]{1,80}$/.test(v) ? v : "-");

/** One audit line for an attempt to show, quit or force quit an app, refusals included. Returns an error text, or null. */
export function auditQuit(who: QuitWho, mode: string, bundleId: unknown, pid: unknown, outcome: string, now = new Date()): string | null {
  try {
    mkdirSync(dirname(policyAuditFilePath()), { recursive: true });
  } catch (err) {
    return `audit append failed (${(err as NodeJS.ErrnoException).code ?? (err as Error).name})`;
  }
  const pidText = typeof pid === "number" && Number.isInteger(pid) ? String(pid) : "-";
  return appendAudit({
    ts: now.toISOString(), session_id: who.id, agent_id: null, role: who.agent ? "manager" : "owner", tool: "claude-manager", cap: "machine",
    decision: outcome === "refused" ? "deny" : "allow", rule: `app-quit:${ident(mode)}`, mode: null,
    detail: { command: `${ident(bundleId)} pid ${pidText} ${ident(outcome)}`.slice(0, DETAIL_MAX) },
  });
}
