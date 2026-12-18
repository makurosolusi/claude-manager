import type { Capability } from "../../policy/policy.types.ts";
import type { AuditDetail, AuditRow, LogDetail } from "../../server/policy.types.ts";
import type { ToneKey } from "@/lib/color.tokens.ts";
import { fmtTime } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { botName, isDivisionManager } from "@/lib/bot.persona.ts";
import { agentLabel, CAP_PLAIN, changeWho, noticeText } from "@/lib/protection.text.ts";

// "What happened" rows in plain words (v3.13.0): who, what on which target, the outcome and the rule behind it.

export const NOT_RECORDED = "Details weren't recorded for this event (before this version).";
const INTRO = "For your information; nothing here waits for you.";
/** Page subtitle for the `logDetail` level in effect. */
export const LOG_DETAIL_NOTE: Record<LogDetail, string> = {
  full: `${INTRO} The project, file or folder and the command are recorded on this computer only, with passwords and keys removed.`,
  basic: `${INTRO} File and folder names are recorded on this computer only; commands are not.`,
  off: `${INTRO} Commands and paths are not recorded (setting logDetail is off).`,
};

/** An agent the policy did not know: row "unknown" and no name of its own. */
export const UNKNOWN_AGENT = "An agent claude-manager didn't recognise";

/** Who did it: the persona nickname of the agent's own name when recorded, else of the policy row; `role` is the row when it differs. */
export function whoOf(r: Pick<AuditRow, "role" | "detail"> & { rule?: string }): { name: string; face: string; role?: string } {
  const own = r.detail?.agent;
  if (r.rule?.startsWith("manager-change:")) return { name: changeWho(own), face: own && isDivisionManager(own) ? own : "manager" };
  if (own) return { name: botName(own), face: own, ...(own !== r.role ? { role: r.role === "unknown" ? "not in your agents" : agentLabel(r.role) } : {}) };
  return { name: r.role === "unknown" ? UNKNOWN_AGENT : r.role === "main" ? agentLabel(r.role) : botName(r.role), face: r.role };
}

/** [after it happened, as asked or tried] per capability. */
const ACTION: Record<Capability, [done: string, base: string]> = {
  read: ["Read", "read"], edit: ["Edited", "edit"], test: ["Ran tests", "run tests"], shell: ["Ran", "run"], web: ["Opened", "open"],
  agents: ["Started agent", "start agent"], git: ["Ran git", "run git"], push: ["Pushed or published", "push or publish"],
  mcp: ["Used", "use"], secrets: ["Used secret file", "use secret file"], control: ["Changed the protection", "change the protection"], delete: ["Deleted folder", "delete folder"],
};
const isCap = (c: string | null): c is Capability => !!c && Object.hasOwn(ACTION, c);
const projectName = (p: string | undefined) => (p ? p.replace(/\/+$/, "").split("/").at(-1) || p : undefined);

/** One action as parts: the verb, its object (a path, command or tool, shown as code) and the project's name. */
export interface Action { verb: string; object?: string; project?: string }

/** The action of a row in plain words; rows that are not one call (a manager's change, an order, sleep) keep their sentence. */
export function actionOf(r: Pick<AuditRow, "role" | "cap" | "decision" | "rule" | "detail">): Action {
  const d = r.detail;
  const special = /^(?:manager-change:|notice:two-writers|worker:drain|order|revoke|owner-order|sleep:|asleep:ask-user|hook-error:)/.test(r.rule);
  if (!d || !isCap(r.cap) || special || !["notice", "allow", "ask", "deny"].includes(r.decision)) return { verb: noticeText(r), project: projectName(d?.project) };
  const [done, base] = ACTION[r.cap];
  const verb = r.decision === "ask" ? `Asked to ${base}` : r.decision === "deny" ? `Tried to ${base}` : done;
  const object = r.cap === "mcp" ? d.tool : r.cap === "delete" || r.cap === "secrets" ? d.target ?? d.command : d.command ?? d.target ?? (r.cap === "web" ? d.tool : undefined);
  return { verb: object ? verb : `${verb}${r.cap === "mcp" ? " MCP tools" : ""}`, object, project: projectName(d.project) };
}

/** The action as one line: "Deleted folder `dist/qa` in claude-smart-model". */
export function actionSentence(r: Parameters<typeof actionOf>[0]): string {
  const a = actionOf(r);
  return `${a.verb}${a.object ? ` \`${a.object}\`` : ""}${a.project ? ` in ${a.project}` : ""}`;
}

/** Outcome badge. A notice is a call nothing stopped; an Ask's answer is given in Claude Code or the dashboard, not in this record. */
export function outcomeOf(r: Pick<AuditRow, "decision" | "rule">): { label: string; tone: ToneKey } {
  if (r.decision === "deny") return r.rule.startsWith("to-manager:") ? { label: "Sent to its manager", tone: "warning" } : { label: "Blocked", tone: "danger" };
  if (r.decision === "ask") return { label: "Asked you", tone: "warning" };
  if (r.decision === "allow" || r.decision === "notice") return { label: "Allowed", tone: "success" };
  if (r.decision === "block") return { label: "Kept working", tone: "info" };
  if (r.decision === "error") return { label: "Failed", tone: "danger" };
  return { label: r.decision, tone: "neutral" };
}

const capName = (c: string | undefined) => (isCap(c ?? null) ? CAP_PLAIN[c as Capability] : c ?? "");

/** The rule behind the outcome, and who decided: policy, the owner, a manager or autopilot. */
export function ruleOf(rule: string): { chip: string; by: string } {
  const [head = "", rest = ""] = rule.split(/:(.*)/s);
  const cell = /^([^.]+)\.(.+)$/.exec(rest);
  if (head === "role" && cell) return { chip: `${agentLabel(cell[1]!)} · ${capName(cell[2])}`, by: "Your rule on the Protection page" };
  if (head === "protect") return { chip: `Protection · ${capName(rest)}`, by: "Protection mode (no rule of yours)" };
  if (head === "notice") return { chip: "Noted only", by: "Nothing decided it; noted for you" };
  if (head === "overlay" || head === "delegated") return { chip: "Manager's grant", by: "A manager's time-limited grant" };
  if (head === "owner-order" || head === "order-worker" || head === "order") return { chip: "Your order", by: "You, in chat" };
  if (head === "revoke") return { chip: "Your order", by: "You, in chat" };
  if (head === "to-manager") return { chip: "Manager decides", by: "Protection: let the manager decide" };
  if (head === "unattended") return { chip: "Scheduled run", by: "Autopilot: nobody to ask in a scheduled run" };
  if (head === "sleep" || head === "asleep") return { chip: "Sleep mode", by: "Autopilot (sleep mode)" };
  if (head === "main" && rest === "cm-tools") return { chip: "Manager tools", by: "Built in: a manager may use its own tools" };
  if (head === "manager-change") return { chip: "Manager change", by: "A manager, through claude-manager" };
  return OTHER_RULES[head] ?? { chip: "Built-in rule", by: "claude-manager" }; // never the raw rule id
}

/** Rules recorded outside the protection matrix (tools, guards, errors), by their head. */
const OTHER_RULES: Record<string, { chip: string; by: string }> = {
  "secret-exec": { chip: "Secret used", by: "You: a stored secret, through secret exec" },
  "telegram-send": { chip: "Telegram", by: "Your Telegram link" },
  browser: { chip: "Browser", by: "The browser tool" },
  "process-stop": { chip: "Process stop", by: "The Machine page" },
  "app-quit": { chip: "App quit", by: "The Machine page" },
  "hook-error": { chip: "Hook error", by: "claude-manager's hook failed; nothing was decided" },
  worker: { chip: "Built-in guard", by: "Built in: only the manager's own session may do this" },
  agent: { chip: "Built-in guard", by: "Built in: only you may use this channel" },
  owner: { chip: "Built-in guard", by: "Built in: only you may do this" },
  "unknown-tool": { chip: "Unknown tool", by: "No rule names this tool" },
};

/** Where "Open chat" goes: the manager when the call ran under one, else the session. */
export function chatHref(r: Pick<AuditRow, "session_id" | "detail">): string | null {
  if (r.detail?.manager) return hashHref(`/managers/${encodeURIComponent(r.detail.manager)}`, {});
  return r.session_id ? hashHref(`/sessions/${encodeURIComponent(r.session_id)}`, {}) : null;
}

/** Every recorded field as label/value pairs, in reading order; absent fields are left out. */
export function detailFields(r: AuditRow): [string, string][] {
  const d: AuditDetail = r.detail ?? {};
  const who = whoOf(r);
  const { chip, by } = ruleOf(r.rule);
  const out: [string, string | null | undefined][] = [
    ["Agent", who.name], ["Role", who.role], ["Action", actionSentence(r)],
    ["Target", d.target], ["Command", d.command], ["Tool", d.tool ?? r.tool], ["Project", d.project], ["Chat", r.session_id], ["Manager", d.manager],
    ["Outcome", outcomeOf(r).label], ["Rule", chip], ["Decided by", by], ["Mode", r.mode], ["Time", fmtTime(r.ts)],
  ];
  return out.filter((f): f is [string, string] => !!f[1]);
}

/** "Copy details": the fields as `Label: value` lines. */
export const detailsText = (r: AuditRow): string =>
  [...detailFields(r).map(([k, v]) => `${k}: ${v}`), ...(r.detail ? [] : [NOT_RECORDED])].join("\n");

/** Rows that read the same (who, outcome, rule, target, command, chat) next to each other; `count` = how many. */
export interface NoticeGroup { row: AuditRow; count: number; ids: string[] }
const sameKey = (r: AuditRow) =>
  JSON.stringify([r.role, r.decision, r.rule, r.cap, r.session_id, r.detail?.agent, r.detail?.target, r.detail?.command, r.detail?.tool]);

/** Groups identical consecutive rows (a page is newest first, so the group shows its newest row). */
export function groupNotices(rows: readonly AuditRow[]): NoticeGroup[] {
  const out: NoticeGroup[] = [];
  for (const r of rows) {
    const last = out.at(-1);
    if (last && sameKey(last.row) === sameKey(r)) {
      last.count++;
      last.ids.push(r.id);
    } else out.push({ row: r, count: 1, ids: [r.id] });
  }
  return out;
}
