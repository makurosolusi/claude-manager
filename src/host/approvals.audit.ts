import { closeSync, constants, fstatSync, mkdirSync, openSync, renameSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { appDir } from "../app.paths.ts";

// Approval audit (PLAN/10 §11): one short JSON line per answer. Never tool input, never answer text.

const AUDIT_MODE = 0o600;
const DIR_MODE = 0o700;
const FIELD_MAX = 64;
/** Lines stay below this so one O_APPEND write is atomic and readable. */
export const AUDIT_LINE_MAX_BYTES = 512;
export const AUDIT_ROTATE_BYTES = 5 * 1024 * 1024;
const SAFE_RE = /^[A-Za-z0-9_.:=-]+$/;

export type AuditDecision =
  | "allow" | "deny" | "timeout" | "away" | "host-error" | "approve" | "temporary"
  /** Answered at the TUI of a terminal manager; the outcome is not known to the host. */
  | "terminal"
  /** `kind: "worker"` lines: the outcome of an owner's worker control. */
  | "stopped" | "stopping" | "paused" | "resumed" | "refused" | "error"
  /** A triage line (`by: "triage"`): what the model said, or why it was not asked; never an answer. */
  | "triage";

export interface ApprovalAuditLine {
  ts: string;
  /** For `kind: "worker"`, the worker's task id. */
  approval_id: string;
  manager_id: string;
  /** For `kind: "worker"`, the action: stop, pause or resume. */
  tool: string;
  kind: "tool" | "question" | "plan" | "policy" | "worker";
  decision: AuditDecision;
  /** "loopback", a device id, "timeout", "away" or "watcher". */
  by: string;
  latency_ms: number;
  /** Policy requests only, e.g. "coder.shell=allow". */
  change?: string;
  /** Triage lines only: `triage:allow`, `triage:ask`, `triage:ineligible:<why>`, `triage:cap` or `triage:error`. */
  rule?: string;
  verdict?: "allow" | "ask";
  /** Triage flags, each cleaned, at most `AUDIT_FLAGS_MAX`. */
  flags?: string[];
  model?: string;
}

/** Triage flags kept per audit line, so the line stays under `AUDIT_LINE_MAX_BYTES`. */
export const AUDIT_FLAGS_MAX = 3;

/** Short identifier-like value, else "-": untrusted text never reaches the audit as-is. MCP tool names are cut to `mcp__<server>`. */
export function clean(v: unknown): string {
  const raw = typeof v === "string" ? v : "";
  const name = raw.startsWith("mcp__") ? raw.split("__").slice(0, 2).join("__") : raw;
  return name.length <= FIELD_MAX && SAFE_RE.test(name) ? name : "-";
}

/** Host-side audit file (spec §4.2); injectable for tests. */
export const approvalAuditPath = () => join(appDir(), "host", "approvals.jsonl");

/** The line as it will be written: every free field cleaned. Throws only if a clean line is still too long (a bug). */
export function renderAuditLine(line: ApprovalAuditLine): string {
  const out = JSON.stringify({
    ...line,
    approval_id: clean(line.approval_id), manager_id: clean(line.manager_id), tool: clean(line.tool), by: clean(line.by),
    ...(line.change === undefined ? {} : { change: clean(line.change) }),
    ...(line.rule === undefined ? {} : { rule: clean(line.rule) }),
    ...(line.verdict === undefined ? {} : { verdict: line.verdict === "allow" ? "allow" : "ask" }),
    ...(line.flags === undefined ? {} : { flags: line.flags.slice(0, AUDIT_FLAGS_MAX).map(clean) }),
    ...(line.model === undefined ? {} : { model: clean(line.model) }),
  });
  if (Buffer.byteLength(out) >= AUDIT_LINE_MAX_BYTES) throw new Error(`approval audit line is ${Buffer.byteLength(out)} bytes; limit ${AUDIT_LINE_MAX_BYTES}`);
  return `${out}\n`;
}

/** Appends one line (rotating at 5 MiB, keeping one). Returns an error message instead of throwing: audit I/O never changes an answer. */
export function appendApprovalAudit(line: ApprovalAuditLine, path = approvalAuditPath()): string | null {
  try {
    const text = renderAuditLine(line);
    mkdirSync(dirname(path), { recursive: true, mode: DIR_MODE });
    const fd = openSync(path, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT, AUDIT_MODE);
    let rotate = false;
    try {
      rotate = fstatSync(fd).size >= AUDIT_ROTATE_BYTES;
      if (!rotate) writeSync(fd, text);
    } finally {
      closeSync(fd);
    }
    if (rotate) {
      renameSync(path, `${path}.1`);
      return appendApprovalAudit(line, path);
    }
    return null;
  } catch (err) {
    return `approval audit append failed (${(err as NodeJS.ErrnoException).code ?? (err as Error).name})`;
  }
}
