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
  | "triage"
  /** `kind: "grant"` lines: a manager grant was set or revoked. */
  | "grant" | "revoke";

export interface ApprovalAuditLine {
  ts: string;
  /** For `kind: "worker"`, the worker's task id; for `kind: "grant"`, the grant id. */
  approval_id: string;
  manager_id: string;
  /** For `kind: "worker"`, the action: stop, pause or resume; for `kind: "grant"`, the verb. */
  tool: string;
  kind: "tool" | "question" | "plan" | "policy" | "worker" | "grant";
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
  /** Grant lines only: the target worker type and id, the capabilities, the expiry and the manager's reason (capped). */
  agent_type?: string;
  agent_id?: string;
  caps?: string[];
  until?: string;
  reason?: string;
}

/** Triage flags kept per audit line, so the line stays under `AUDIT_LINE_MAX_BYTES`. */
export const AUDIT_FLAGS_MAX = 3;
/** Grant reasons are free text from the manager: cut to this, printable ASCII only, so the line stays short. */
export const AUDIT_REASON_MAX = 120;
const CAPS_MAX = 10;

/** Free text made safe for one audit line: non-printable characters, quotes and backslashes become "?", then cut to `AUDIT_REASON_MAX`. */
export const auditReason = (v: unknown): string => (typeof v === "string" ? v.replace(/[^\x20-\x7e]|["\\]/g, "?").slice(0, AUDIT_REASON_MAX) : "");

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
  const obj = {
    ...line,
    approval_id: clean(line.approval_id), manager_id: clean(line.manager_id), tool: clean(line.tool), by: clean(line.by),
    ...(line.change === undefined ? {} : { change: clean(line.change) }),
    ...(line.rule === undefined ? {} : { rule: clean(line.rule) }),
    ...(line.verdict === undefined ? {} : { verdict: line.verdict === "allow" ? "allow" : "ask" }),
    ...(line.flags === undefined ? {} : { flags: line.flags.slice(0, AUDIT_FLAGS_MAX).map(clean) }),
    ...(line.model === undefined ? {} : { model: clean(line.model) }),
    ...(line.agent_type === undefined ? {} : { agent_type: clean(line.agent_type) }),
    ...(line.agent_id === undefined ? {} : { agent_id: clean(line.agent_id) }),
    ...(line.caps === undefined ? {} : { caps: line.caps.slice(0, CAPS_MAX).map(clean) }),
    ...(line.until === undefined ? {} : { until: clean(line.until) }),
    ...(line.reason === undefined ? {} : { reason: auditReason(line.reason) }),
  };
  let out = JSON.stringify(obj);
  // A grant reason gives way first: it is cut by the overflow (one byte per character, nothing in it needs escaping).
  const over = Buffer.byteLength(out) - (AUDIT_LINE_MAX_BYTES - 1);
  if (over > 0 && obj.reason) out = JSON.stringify({ ...obj, reason: obj.reason.slice(0, Math.max(0, obj.reason.length - over)) });
  if (Buffer.byteLength(out) >= AUDIT_LINE_MAX_BYTES) throw new Error(`approval audit line is ${Buffer.byteLength(out)} bytes; limit ${AUDIT_LINE_MAX_BYTES}`);
  return `${out}\n`;
}

/**
 * Grant lines (`kind: "grant"`, `decision: "grant"`) at or after `since` (ISO) in the audit file and its rotated copy;
 * grants that expired since still count. A missing file counts 0; a torn or foreign line is skipped.
 * ponytail: reads the whole file (at most 2 × AUDIT_ROTATE_BYTES) per call; keep a host-side counter if this gets polled hard.
 */
export async function countGrantsSince(since: string, path = approvalAuditPath()): Promise<number> {
  let n = 0;
  for (const p of [`${path}.1`, path]) {
    const f = Bun.file(p);
    if (!(await f.exists()) || f.lastModified < Date.parse(since)) continue; // untouched since `since`: nothing new in it
    for (const raw of (await f.text()).split("\n")) {
      if (!raw.includes('"decision":"grant"')) continue;
      let l: Partial<ApprovalAuditLine>;
      try {
        l = JSON.parse(raw) as Partial<ApprovalAuditLine>;
      } catch {
        continue; // a torn last line (concurrent append) is not a grant yet
      }
      if (l.kind === "grant" && l.decision === "grant" && typeof l.ts === "string" && l.ts >= since) n++;
    }
  }
  return n;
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
