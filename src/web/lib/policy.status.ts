import type { Capability } from "../../policy/policy.types.ts";
import { CAPABILITIES } from "../../policy/policy.presets.ts";
import type { PolicyResponse, PolicyRow, PolicyStatus } from "../../server/policy.types.ts";
import { plural } from "./format.ts";
import { CAP_NOUN } from "./policy.matrix.ts";

// policy.sleep.ts pulls in node modules, so the browser keeps its own clock format; the constants file is node-free.
import { HOUR_MS, SLEEP_DEFAULT_HOURS } from "../../policy/policy.sleep.constants.ts";
const pad = (n: number) => String(n).padStart(2, "0");
/** HH:MM of an ISO time in the browser's local time zone. */
export const clockOf = (iso: string): string => { const d = new Date(iso); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const MINUTE_MS = 60_000;
const FIVE_MIN_MS = 5 * MINUTE_MS;
const MINUTES_PER_HOUR = 60;

export const STATUS_LABEL: Record<PolicyStatus, string> = {
  enforced: "Enforced", disabled: "Off", drift: "Drift", blocked: "Blocked", not_set_up: "Not set up",
};
export type BannerAction = "setup" | "turn_on" | "repair";
export interface Banner {
  status: PolicyStatus;
  tone: "warning" | "error" | "info";
  text: string;
  /** Primary button; null when read-only or nothing can be done from the UI. */
  cta: { label: string; action: BannerAction; href?: string } | null;
  /** Shown instead of a button in read-only mode. */
  hint?: string;
}
/** Why a `drift` policy isn't enforced, parsed from the server's free-text reasons. */
export type DriftCause = "hook_missing" | "hook_edited" | "snapshot_stale" | "other";

export const CLI_HINT = "Run: claude-manager policy apply balanced";
/** Shown when the dashboard runs from source: a hook can't be registered, so every apply-type control is off. */
export const SOURCE_NOTICE = "This dashboard runs from source code, so it can't install the policy hook. Run `claude-manager dashboard` (the installed binary) to set up or change the policy.";
export const DEV_HINT = "Developers: start the dashboard with CLAUDE_MANAGER_DEV_POLICY=1";
export const NO_APPLY_TITLE = "Unavailable: this dashboard runs from source and can't install the policy hook. Use the installed binary.";
const trimDot = (s: string) => s.replace(/[.\s]+$/, "");

/** Best-effort cause of a drift from its first reason. */
export function driftCause(reasons: readonly string[]): DriftCause {
  const r = (reasons[0] ?? "").toLowerCase();
  if (/snapshot/.test(r)) return "snapshot_stale";
  if (/hook/.test(r) && /(edit|chang|differ|modif)/.test(r)) return "hook_edited";
  if (/hook/.test(r)) return "hook_missing";
  return "other";
}

/** Banner for `GET /api/policy` (§6.1); null while enforced or before the first load. */
export function policyBanner(p: PolicyResponse | null, readOnly: boolean): Banner | null {
  if (!p || p.status === "enforced") return null;
  const reason = p.reasons[0] ? trimDot(p.reasons[0]) : "";
  const b: Omit<Banner, "cta"> & { cta: Banner["cta"] } = (() => {
    switch (p.status) {
      case "not_set_up":
        return { status: p.status, tone: "warning" as const, cta: { label: "Set up policy", action: "setup" as const, href: "#/policy?setup=1" },
          text: "Workers will ask you for every tool. Set up a policy so the manager's team can work while push and secrets stay with you." };
      case "disabled":
        return { status: p.status, tone: "warning" as const, cta: { label: "Turn on", action: "turn_on" as const },
          text: "Policy is off. Workers ask you for every tool." };
      case "drift":
        return { status: p.status, tone: "error" as const, cta: { label: "Repair", action: "repair" as const },
          text: `Policy is set but not enforced${reason ? `: ${reason}` : ""}.` };
      default:
        return { status: p.status, tone: "info" as const, cta: null, text: reason || "Policy can't be changed here: managed settings block it." };
    }
  })();
  if (readOnly && b.cta) return { ...b, cta: null, hint: CLI_HINT };
  // Set up, Turn on and Repair all need the hook; from source the only honest action is to open the page that explains why.
  return b.cta && !p.can_apply ? { ...b, cta: { label: "Open policy", action: b.cta.action }, hint: DEV_HINT } : b;
}

export type SleepAction = "wake" | "report" | "finish";
export interface SleepBanner {
  tone: "info" | "success" | "warning";
  text: string;
  /** Primary button; null when read-only (asleep/expired) so only a hint shows. */
  cta: { label: string; action: SleepAction; href?: string } | null;
  hint?: string;
}
export const SLEEP_HINT = "Run: claude-manager sleep off";
export const SLEEP_REPORT_HREF = "#/policy?sleep=report";

/** Sleep banner (PLAN/09 §6.1); null when no sleep is current or recent. */
export function sleepBanner(p: PolicyResponse | null, readOnly: boolean): SleepBanner | null {
  const s = p?.sleep;
  if (!s) return null;
  const roHint = readOnly ? { cta: null, hint: SLEEP_HINT } : null;
  if (s.state === "asleep") {
    return { tone: "info", text: `Sleeping until ${clockOf(s.until)}. Agents keep working; anything that would ask you is saved for the morning report.`, cta: { label: "Wake now", action: "wake", href: "#/policy" }, ...roHint };
  }
  if (s.state === "expired") return { tone: "warning", text: "Sleep time is over, but agents still can't ask you until you wake.", cta: { label: "Wake now", action: "finish" }, ...roHint };
  const { decisions: d, queued: q } = s.counts;
  return {
    tone: "success", cta: { label: "View report", action: "report", href: SLEEP_REPORT_HREF },
    text: `While you slept (${clockOf(s.since)}–${clockOf(s.endedAt ?? s.until)}): ${plural(d, "decision")}, ${plural(q, "thing")} saved for you.`,
  };
}

/** Why sleep mode can't start from the UI, with what to do; null when it can. */
export function sleepBlocker(p: PolicyResponse): string | null {
  if (!p.can_apply) return "Start the dashboard from the installed binary to use sleep mode";
  if (p.status === "not_set_up" || !p.config) return "Set up a policy first to use sleep mode";
  if (p.status === "disabled") return "Turn the policy on first to use sleep mode";
  if (p.status !== "enforced") return "Repair the policy first: it is not enforced";
  return null;
}

/** "3h 12m" left until `until`; "under a minute" at the end. */
export function timeLeft(until: string, now: number = Date.now()): string {
  const min = Math.max(0, Math.floor((Date.parse(until) - now) / MINUTE_MS));
  if (min < 1) return "under a minute";
  return min < MINUTES_PER_HOUR ? `${min}m` : `${Math.floor(min / MINUTES_PER_HOUR)}h ${min % MINUTES_PER_HOUR}m`;
}

/** Wake time `hours` from now, rounded to 5 minutes, as "HH:MM" (the server reads HH:MM as its next occurrence). */
export function defaultWake(now: Date = new Date(), hours: number = SLEEP_DEFAULT_HOURS): string {
  const t = new Date(Math.round((now.getTime() + hours * HOUR_MS) / FIVE_MIN_MS) * FIVE_MIN_MS);
  return clockOf(t.toISOString());
}

/** The wake time the form starts with. */
export const MORNING = "07:00";
const MORNING_HOUR = 7;
/** Quick wake chips: `value` goes into the time input. The morning one says "Today" before 07:00. */
export const wakeChips = (now: Date = new Date()): { label: string; value: string }[] => [
  { label: "6 h", value: defaultWake(now, 6) },
  { label: "8 h", value: defaultWake(now, 8) },
  { label: `${now.getHours() < MORNING_HOUR ? "Today" : "Tomorrow"} ${MORNING}`, value: MORNING },
];

const READ_KEY = "cm.sleep.report.read";
/** True when this viewer marked the report of the sleep that began at `since` as read (per browser; unreadable storage = unread). */
export function isReportRead(since: string): boolean {
  try { return localStorage.getItem(READ_KEY) === since; } catch { return false; }
}
/** Marks the report of the sleep that began at `since` as read in this browser; false when storage is blocked (it shows again on reload). */
export function markReportRead(since: string): boolean {
  try { localStorage.setItem(READ_KEY, since); return true; } catch { return false; }
}

/** Warning dot on the Agents/Policy switch while the policy isn't enforced. */
export const needsAttention = (p: PolicyResponse | null): boolean => !!p && p.status !== "enforced";

const ASK_DENY_CAPS = CAPABILITIES.filter((c) => c !== "read" && c !== "push");
const list = (row: PolicyRow, d: string, caps: readonly Capability[]) => caps.filter((c) => row.cells[c].decision === d).map((c) => CAP_NOUN[c]);

/** Agents-list column text, e.g. "Edits + tests · asks shell · push → owner". `row` undefined = not covered by the policy. */
export function effectiveLine(row: PolicyRow | undefined, status: PolicyStatus | null): string {
  if (status !== "enforced") return "Off";
  if (!row) return "Unknown policy";
  const allow = list(row, "allow", CAPABILITIES.filter((c) => c !== "push")); // push has its own part below
  const shown = allow.length > 1 ? allow.filter((n) => n !== CAP_NOUN.read) : allow;
  const ask = list(row, "ask", ASK_DENY_CAPS);
  const deny = list(row, "deny", ASK_DENY_CAPS);
  const parts: string[] = [];
  if (shown.length) parts.push(shown.join(" + ").replace(/^./, (ch) => ch.toUpperCase()));
  if (ask.length) parts.push(`asks ${ask.join(", ")}`);
  if (deny.length) parts.push(`no ${deny.join(", ")}`);
  const push = row.cells.push.decision;
  parts.push(push === "allow" ? "push allowed (high risk)" : push === "deny" ? "push denied" : "push → owner");
  return parts.join(" · ");
}
