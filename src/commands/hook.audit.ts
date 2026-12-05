import { closeSync, constants, fstatSync, openSync, writeSync } from "node:fs";
import { policyAuditFilePath } from "../policy/policy.paths.ts";
import type { AuditDetail } from "../policy/audit.detail.ts";
import type { HookInput, PolicyResult } from "../policy/policy.types.ts";

// Hook audit lines (PLAN/08 §2.7), shared by `hook pre-tool-use` and `hook sleep`. Kept light: the hook fast path loads it.

/** The hook stops appending past this size; `sync` has not ingested/rotated the file (spec §2.7). */
export const HOOK_AUDIT_MAX_BYTES = 20 * 1024 * 1024;
const AUDIT_FILE_MODE = 0o600;
const FIELD_MAX = 64; // with `detail` capped too, an audit line stays around 1 KiB: one small O_APPEND write
const SAFE_RE = /^[A-Za-z0-9_.:-]+$/;

/** The only fields ever written to the audit file. Never raw tool input or prompts; paths and a redacted command only in `detail`, at the owner's `logDetail` level. */
export interface AuditLine {
  ts: string;
  session_id: string | null;
  agent_id: string | null;
  role: string;
  tool: string;
  cap: string | null;
  decision: string;
  rule: string;
  mode: string | null;
  /** Absent with `logDetail` "off" and on lines written before v3.13.0. */
  detail?: AuditDetail;
}

/** Value if it is a short identifier-like string, else null (untrusted input never reaches the audit as-is). */
export const safe = (v: unknown): string | null => (typeof v === "string" && v.length <= FIELD_MAX && SAFE_RE.test(v) ? v : null);

/** MCP tool names are cut to `mcp__<server>` (spec §2.7). */
function auditTool(v: unknown): string {
  const t = typeof v === "string" ? v : "";
  const name = t.startsWith("mcp__") ? t.split("__").slice(0, 2).join("__") : t;
  return safe(name) ?? "-";
}

/** The audit line for one PreToolUse decision. */
export function auditLine(input: HookInput, r: Pick<PolicyResult, "row" | "cap" | "rule"> & { decision: string }, detail?: AuditDetail | null): AuditLine {
  return {
    ts: new Date().toISOString(),
    session_id: safe(input.session_id),
    agent_id: safe(input.agent_id),
    role: r.row,
    tool: auditTool(input.tool_name),
    cap: r.cap,
    decision: r.decision,
    rule: r.rule,
    mode: safe(input.permission_mode),
    ...(detail ? { detail } : {}),
  };
}

/** One O_APPEND write per line. Returns an error message for stderr instead of throwing: audit I/O never changes the decision. */
export function appendAudit(line: AuditLine): string | null {
  const path = policyAuditFilePath();
  try {
    const fd = openSync(path, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT, AUDIT_FILE_MODE);
    try {
      if (fstatSync(fd).size <= HOOK_AUDIT_MAX_BYTES) writeSync(fd, `${JSON.stringify(line)}\n`);
    } finally {
      closeSync(fd);
    }
    return null;
  } catch (err) {
    return `audit append failed (${(err as NodeJS.ErrnoException).code ?? (err as Error).name})`;
  }
}
