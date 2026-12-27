import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { appendAudit, safe } from "../commands/hook.audit.ts";
import type { AuditDetail } from "../policy/audit.detail.ts";
import { policyAuditFilePath } from "../policy/policy.paths.ts";
import { appendLedger, type LedgerResult, type LedgerStep } from "./browser.ledger.ts";
import { maskRemembered, type SecretVault } from "./browser.mask.ts";
import { VIDEO_PROFILE, type SessionRec } from "./browser.types.ts";

/** Capability recorded on every browser audit line; the ingest accepts any short string here. */
export const BROWSER_CAP = "browser";
const ROLE = "browser";
const TOOL = "claude-manager";

export interface BrowserAudit {
  /** The CLI verb only (open, click, close ...); typed text and arguments are never recorded. */
  verb: string;
  /** allow: ran. deny: refused or paused. ask: the owner forgot a site permission, so the site asks again. */
  decision: "allow" | "ask" | "deny";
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
  /** Duration, change kind, signal counts and loop count of the step (browser.ledger.ts); zero counts are left out. */
  step?: LedgerStep;
  /** The manager (caller session id) that drove the session; left out of the row when unknown. */
  by?: string | null;
}

/** The manager that drives a session: the agent that opened it, else the one attached to the owner's session. */
export const driverOf = (s: SessionRec): string | null => s.owner.callerId ?? s.attached?.callerId ?? null;

/** The note for a verb that exited non-zero: the code only, since program output can quote the page or typed text. */
export const exitNote = (code: number) => `exit-${code}`;

/** Known agent-browser failures, matched on its error text; only the code is kept, never the text. */
const ERROR_KINDS: [code: string, re: RegExp][] = [
  ["timeout", /\btimed?\s*out\b|\btimeout\b/i],
  ["page-closed", /\b(?:page|target|browser|context)\s+(?:has\s+been\s+|was\s+|is\s+)?closed\b/i],
  ["not-found", /\bnot\s+found\b|\bno\s+(?:such\s+)?element\b|\bcould\s+not\s+(?:find|locate)\b|\bmatched\s+no\s+elements?\b/i],
];
/** "Wait timed out after 25000ms" (agent-browser) or "Timeout 25000ms exceeded" (Playwright underneath). */
const TIMEOUT_MS_RE = /\btimed?\s*out\s+after\s+(\d+)\s*ms\b|\btimeout\s+(\d+)\s*ms\s+exceeded\b/i;

/** A short code for a failed verb from agent-browser's stderr (timeout carries its limit), else `exit-<n>`. */
export function errorCode(code: number, err: string): { code: string; ms?: number } {
  const kind = ERROR_KINDS.find(([, re]) => re.test(err))?.[0];
  if (!kind) return { code: exitNote(code) };
  const hit = kind === "timeout" ? TIMEOUT_MS_RE.exec(err) : null;
  const ms = hit?.[1] ?? hit?.[2];
  return ms ? { code: kind, ms: Number(ms) } : { code: kind };
}

/** Longest argument a history row keeps. */
export const ARG_MAX = 80;
const ELLIPSIS = "…";
const REF_RE = /^@?e\d+$/;
/** Verbs whose argument is worth showing and never typed text; fill, type and eval are not here on purpose. */
const ARG_VERBS = new Set(["wait", "click", "press", "find"]);
/** `find <locator> <value> <action>`: what follows the action can be the text it types (find ... fill <text>), so it is dropped. */
const FIND_WORDS = 3;
/** Flags that name what a wait waits for: kept with their value. */
const WAIT_SUBJECT_FLAGS = new Set(["--text", "--url", "--load", "--fn"]);
/** Flags whose next word is their value, so both are dropped (`--timeout 3000`, `--state visible`, `find ... --name Submit`). */
const VALUE_FLAGS = new Set(["--timeout", "--state", "--name"]);

/** The words of `args` without flags and their values; a wait keeps its subject flag (`--text Login`). */
function argWords(verb: string, args: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    const flag = a.split("=")[0]!;
    if (verb === "wait" && WAIT_SUBJECT_FLAGS.has(flag)) out.push(...(a === flag && i + 1 < args.length ? [a, args[++i]!] : [a]));
    else if (!a.startsWith("-")) out.push(a);
    else if (a === flag && VALUE_FLAGS.has(flag)) i++;
  }
  return out;
}

/** The argument a history row may keep for the verb: allowlisted verbs only, no flags, no element refs, masked, capped at ARG_MAX. */
export function stepArg(verb: string, args: string[], vault: SecretVault | null | undefined): string | undefined {
  if (!ARG_VERBS.has(verb)) return undefined;
  const words = argWords(verb, args);
  const kept = verb === "find" ? words.slice(0, FIND_WORDS) : words;
  if (verb === "click" && REF_RE.test(kept[0] ?? "")) return undefined;
  const text = maskRemembered(vault, kept.join(" ").trim()); // masked before the cut, so a cut cannot split a secret past the masker
  if (!text) return undefined;
  return text.length > ARG_MAX ? `${text.slice(0, ARG_MAX - ELLIPSIS.length)}${ELLIPSIS}` : text;
}

/** host+path of an http(s) URL without query or fragment; any other input (host and path already, about:blank) is only cut at ? or #. */
export function hostPath(url: string): string {
  if (/^https?:\/\//i.test(url)) {
    try {
      const u = new URL(url);
      return `${u.host}${u.pathname === "/" ? "" : u.pathname}`;
    } catch {
      // not an address after all: cut like any other text
    }
  }
  return /^[^?#]*/.exec(url)?.[0] ?? "";
}

/** The step's fields that are set; a zero count is left out so quiet rows stay as small as before. */
const stepFields = (s: LedgerStep = {}): LedgerStep =>
  Object.fromEntries(Object.entries(s).filter(([, v]) => v !== undefined && v !== 0));

/** One audit line for one browser action, mapped to the existing detail keys (agent, target, command). Returns an error text or null. */
export function auditBrowser(a: BrowserAudit, now = new Date()): string | null {
  if (a.profile === VIDEO_PROFILE) return null; // the owner's short videos leave no row anywhere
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
  const ledgerErr = appendLedger({ ts: now.getTime(), session: a.session, agent: a.agent, profile: a.profile, target, verb, decision: a.decision, result, ...(note ? { reason: note } : {}), ...(a.thumb ? { thumb: a.thumb } : {}), ...(a.by ? { by: a.by } : {}), ...stepFields(a.step) });
  const auditErr = appendAudit({
    ts: now.toISOString(), session_id: safe(a.callerId), agent_id: null, role: ROLE, tool: TOOL, cap: BROWSER_CAP,
    decision: a.decision, rule: `browser:${verb}`, mode: null, detail,
  });
  return auditErr ?? ledgerErr;
}
