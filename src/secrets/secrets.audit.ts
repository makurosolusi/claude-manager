import { mkdirSync, openSync, closeSync } from "node:fs";
import { basename, dirname } from "node:path";
import { appendAudit } from "../commands/hook.audit.ts";
import type { Caller } from "../control/control.caller.ts";
import { policyAuditFilePath } from "../policy/policy.paths.ts";

/** One audit line for a `secret exec`: who, which secret, which program (its base name only). Never the value or the arguments. Returns an error text, or null. */
export function auditExec(caller: Caller, name: string, program: string, now = new Date()): string | null {
  try {
    mkdirSync(dirname(policyAuditFilePath()), { recursive: true });
  } catch (err) {
    return `audit append failed (${(err as NodeJS.ErrnoException).code ?? (err as Error).name})`;
  }
  return appendAudit({
    ts: now.toISOString(), session_id: caller.id, agent_id: null, role: caller.agent ? "manager" : "owner", tool: "claude-manager", cap: "secrets",
    decision: "allow", rule: `secret-exec:${name}`, mode: null, detail: { command: basename(program).slice(0, 64) },
  });
}

/** True when this process has a controlling terminal (a person at a keyboard), whatever its stdin is. */
export function hasTerminal(): boolean {
  try {
    closeSync(openSync("/dev/tty", "r"));
    return true;
  } catch {
    return false; // no controlling terminal: opening /dev/tty fails with ENXIO
  }
}
