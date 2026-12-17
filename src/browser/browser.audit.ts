import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { appendAudit, safe } from "../commands/hook.audit.ts";
import type { AuditDetail } from "../policy/audit.detail.ts";
import { policyAuditFilePath } from "../policy/policy.paths.ts";
import { appendLedger, type LedgerResult } from "./browser.ledger.ts";

/** Capability recorded on every browser audit line; the ingest accepts any short string here. */
export const BROWSER_CAP = "browser";
const ROLE = "browser";
const TOOL = "claude-manager";

export interface BrowserAudit {
  /** The CLI verb only (open, click, close ...); typed text and arguments are never recorded. */
  verb: string;
  /** allow: ran. deny: refused or paused. */
  decision: "allow" | "deny";
  session: string;
  profile: string;
  agent: string;
  /** Host and path of the page, no query. */
  target: string;
  /** Who acted: the caller's session id. */
  callerId: string | null;
  /** Why a deny, or a short code for the action, e.g. "paused". */
  note?: string;
  /** How it ended; absent = ok for an allow, denied for a deny. An error carries its exit code as `exit-<n>` in `note`, never program output. */
  result?: LedgerResult;
  /** Thumbnail file name of the page after a navigation (browser.history.ts). */
  thumb?: string | null;
}

/** The note for a verb that exited non-zero: the code only, since program output can quote the page or typed text. */
export const exitNote = (code: number) => `exit-${code}`;

/** host+path of an http(s) URL without query or fragment; the input cut at ? or # when it is not a URL. */
export function hostPath(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname === "/" ? "" : u.pathname}`;
  } catch {
    return /^[^?#]*/.exec(url)?.[0] ?? "";
  }
}

/** One audit line for one browser action, mapped to the existing detail keys (agent, target, command). Returns an error text or null. */
export function auditBrowser(a: BrowserAudit, now = new Date()): string | null {
  try {
    mkdirSync(dirname(policyAuditFilePath()), { recursive: true });
  } catch (err) {
    return `audit append failed (${(err as NodeJS.ErrnoException).code ?? (err as Error).name})`;
  }
  const verb = safe(a.verb) ?? "other";
  const result: LedgerResult = a.result ?? (a.decision === "deny" ? "denied" : "ok");
  const note = safe(a.note) ?? undefined;
  const target = hostPath(a.target);
  const detail: AuditDetail = {
    agent: a.agent,
    ...(target ? { target } : {}),
    command: [verb, a.profile, a.session, note, result === "ok" ? "" : result].filter(Boolean).join(" "),
  };
  const ledgerErr = appendLedger({ ts: now.getTime(), session: a.session, agent: a.agent, profile: a.profile, target, verb, decision: a.decision, result, ...(note ? { reason: note } : {}), ...(a.thumb ? { thumb: a.thumb } : {}) });
  const auditErr = appendAudit({
    ts: now.toISOString(), session_id: safe(a.callerId), agent_id: null, role: ROLE, tool: TOOL, cap: BROWSER_CAP,
    decision: a.decision, rule: `browser:${verb}`, mode: null, detail,
  });
  return auditErr ?? ledgerErr;
}
