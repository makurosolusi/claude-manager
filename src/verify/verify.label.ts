import { maskText } from "../claude/secret.mask.ts";
import { modelFamily } from "./verify.risk.ts";
import { otherOpen, screenOpen } from "./verify.screen.ts";
import { levelText } from "./verify.track.ts";
import { ALERT_TEXT_MAX, type ClaimCheck, REPORT_CAP_CHARS, type ReportRecord, VERIFY_LABEL_PREFIX } from "./verify.types.ts";

// The one line a manager sees per worker report (plan §3 "Label line"), at most ALERT_TEXT_MAX characters. The detail
// stays on disk behind `claude-manager verify show <rid>`.

/** What clears a need, in the order the manager should try them. */
export const NEEDS_TEXT = "needs: diff|check|review";
const SEP = " · ";

const needs = (r: ReportRecord): string => (!screenOpen(r) ? NEEDS_TEXT : otherOpen(r) ? `${NEEDS_TEXT} + screen` : "needs: screen");

const who = (r: Pick<ReportRecord, "role" | "model">) => `${r.role || "worker"}/${r.model ? modelFamily(r.model) : "?"}`;

/** The first contradicted check, else the first untraced one, as `untraced: "tests pass" (no tests run)`. */
function issue(checks: ClaimCheck[]): string {
  const c = checks.find((x) => x.verdict === "contradicted") ?? checks.find((x) => x.verdict === "untraced");
  return c ? `${c.verdict}: "${c.claim.text}"${c.why ? ` (${c.why})` : ""}` : "";
}

/** Joins the parts; when too long the issue part is shortened first, then the whole line is cut. */
function fit(head: string[], mid: string, tail: string[]): string {
  const line = (m: string) => `${VERIFY_LABEL_PREFIX}${[...head, ...(m ? [m] : []), ...tail].join(SEP)}]`;
  const full = line(mid);
  if (full.length <= ALERT_TEXT_MAX) return full;
  const room = ALERT_TEXT_MAX - line("").length - SEP.length - 1;
  const short = room > 12 ? `${mid.slice(0, room)}…` : "";
  const out = line(short);
  return out.length <= ALERT_TEXT_MAX ? out : `${out.slice(0, ALERT_TEXT_MAX - 2)}…]`;
}

/** Credential-shaped text replaced by the shared secret masker (`prose`: commit hashes and rids stay readable). */
export const masked = (text: string): string => maskText(text, { prose: true }).text;

/** Checks as stored on disk: claim texts and evidence commands masked. */
export const maskChecks = (checks: ClaimCheck[]): ClaimCheck[] =>
  checks.map((c) => ({ ...c, claim: { ...c.claim, text: masked(c.claim.text) }, ...(c.evidence ? { evidence: { ...c.evidence, cmd: masked(c.evidence.cmd) } } : {}) }));

/** The label line of a record, masked. */
export function labelOf(r: ReportRecord): string {
  const verified = r.checks.filter((c) => c.verdict === "verified").length;
  const head = [
    r.rid, who(r), ...levelText(r.track),
    r.risk.level === "high" ? `risk high: ${r.risk.reasons.join(", ")}` : "risk low",
    ...(r.status ? [] : ["no STATUS"]),
    `claims ${verified}/${r.checks.length} verified`,
  ];
  const tail = [
    ...(r.shape.chars > REPORT_CAP_CHARS ? ["over cap"] : []),
    ...(r.spot ? ["spot-check"] : []),
    ...(r.need === "verify" ? [needs(r), `detail: claude-manager verify show ${r.rid}`] : []),
  ];
  return masked(fit(head, issue(r.checks), tail));
}

/** The label of a worker that stopped without a record (the check failed or timed out): it counts as unchecked. */
export const uncheckedLabel = (rid: string, role: string): string =>
  `${VERIFY_LABEL_PREFIX}${[rid, `${role || "worker"}/?`, "unchecked: no claim check ran", NEEDS_TEXT].join(SEP)}]`;
