import type { Approval } from "../../host/approvals.ts";
import type { Capability, PolicyChange } from "../../policy/policy.types.ts";
import type { PolicyResponse } from "../../server/policy.types.ts";
import type { RequestView } from "../../server/policy.requests.api.ts";
import { summarizeInput, whoAnswered } from "@/lib/approval.summary.ts";
import { fmtProject, fmtTime } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { NOT_RECORDED, UNKNOWN_AGENT } from "@/lib/notice.detail.ts";
import { agentLabel, CAP_VERB, DECISION_LABEL } from "@/lib/protection.text.ts";

// "Your answers" rows in plain words (v3.13.0): who asked, what for, your answer, where it applies and whether it still does.

/** Where an answer is changed or revoked; `/policy` redirects to Settings › Protection once that hub exists. */
export const PROTECTION_HREF = hashHref("/policy");
/** Where an "Always allow" rule (a Claude Code permission rule of the project) is seen and removed. */
export const CLAUDE_RULES_HREF = hashHref("/claude");

/** What a capability lets an agent do, a bit more spelled out than CAP_VERB where the short form is unclear. */
const LET: Partial<Record<Capability, string>> = { agents: "start other agents (subagents)", mcp: "use MCP tools (other apps' tools)", control: "change this protection" };
const verbOf = (c: Capability) => LET[c] ?? CAP_VERB[c] ?? c;

export type Scope = "This chat" | "This project" | "Everywhere";
/** null = unknown (the policy has not loaded, or nothing remains to check). */
export interface Effect { text: string; active: boolean | null; href?: string; linkText?: string }

export interface AnswerRow {
  id: string;
  kind: "policy" | "approval";
  /** Agent face key, its shown name and, for one the policy did not know, why. */
  who: { face: string; name: string; why?: string };
  /** Plain words, with the agent in `name` slots: "Let coder start other agents (subagents)". */
  what: string;
  answer: string;
  answerTone: "success" | "danger" | "warning" | "neutral";
  scope: Scope;
  effect: Effect;
  managerId: string | null;
  at: string | undefined;
  askedAt: string | undefined;
  /** Label/value pairs for the expanded row. */
  fields: [string, string][];
  /** Old record that lacks who or what exactly: the row says so. */
  partial: boolean;
  /** A policy request answered "Allow for 24 h": the row offers "Revoke now" while it runs. */
  temporary?: NonNullable<RequestView["temporary"]>;
}

/** The agent a change is about, as a person reads it. */
function whoOfChange(row: string, worker: string | undefined): AnswerRow["who"] {
  if (row !== "unknown") return { face: row, name: agentLabel(row) };
  if (worker && worker !== "unknown") return { face: worker, name: worker, why: `Not recognised: ${worker} is not one of your agents, so the rule for any other agent applies` };
  return { face: "unknown", name: UNKNOWN_AGENT };
}

/** "Let coder start other agents (subagents)" · "Block an unrecognised agent from running …" · "Ask you before …". */
export function changeText(c: Pick<PolicyChange, "row" | "capability" | "decision">): string {
  const who = c.row === "unknown" ? "an unrecognised agent" : agentLabel(c.row);
  const verb = verbOf(c.capability);
  if (c.decision === "allow") return `Let ${who} ${verb}`;
  if (c.decision === "deny") return `Stop ${who} from being able to ${verb}`;
  if (c.decision === "ask") return `Ask you before ${who} may ${verb}`;
  return `Go back to the default for ${who}: ${verb}`;
}

/** Whether each change is still what the Protection page has. */
function policyEffect(r: RequestView, policy: PolicyResponse | undefined, now: number): Effect {
  const link = { href: PROTECTION_HREF, linkText: "Change or revoke in Protection" };
  if (r.status === "denied") return { text: "Nothing was changed", active: null };
  if (r.status !== "approved") return { text: "Expired before an answer; nothing was changed", active: null };
  if (r.temporary && Date.parse(r.temporary.until) <= now) return { text: `Ended ${fmtTime(r.temporary.until)}`, active: false, ...link };
  if (!policy) return { text: "Checking…", active: null, ...link };
  const held = r.changes.every((c) => policy.rows.find((x) => x.row === c.row)?.cells[c.capability]?.decision === c.decision);
  const until = r.temporary ? ` until ${fmtTime(r.temporary.until)}` : "";
  return held ? { text: `Still in effect${until}`, active: true, ...link } : { text: "No longer in effect: changed since", active: false, ...link };
}

/** One answered policy request as an answer row. */
export function policyAnswer(r: RequestView, policy: PolicyResponse | undefined, now = Date.now()): AnswerRow {
  const first = r.changes[0];
  const who = whoOfChange(first?.row ?? "unknown", r.blocked?.worker);
  const answer = r.status === "denied" ? "Denied" : r.status === "expired" ? "Not answered" : r.answer === "temporary" ? "Allowed for 24 h" : "Always";
  const scope: Scope = policy?.config?.scope === "project" ? "This project" : "Everywhere";
  const asker = r.source === "watcher" ? "claude-manager (you kept being asked for this)" : r.managerId ? "Its manager" : undefined;
  const fields: [string, string | undefined][] = [
    ["Agent", who.name], ["Why unrecognised", who.why], ["Asked by", asker], ["What", r.changes.map(changeText).join("; ")],
    ["Rule", r.changes.map((c) => `${agentLabel(c.row)} · ${c.capability} → ${DECISION_LABEL[c.decision]}`).join("; ")],
    ["Blocked tool", r.blocked?.tool], ["Reason given", r.reasons.at(-1)], ["Times asked", r.count > 1 ? String(r.count) : undefined],
    ["Your answer", answer], ["Applies to", scope === "This project" && policy?.config?.projectDir ? `This project (${fmtProject(policy.config.projectDir)})` : scope],
    ["Your note", r.message], ["Manager", r.managerId], ["Asked", r.createdAt && fmtTime(r.createdAt)], ["Answered", r.answeredAt && fmtTime(r.answeredAt)],
  ];
  return {
    id: r.id, kind: "policy", who, what: r.changes.map(changeText).join("; ") || "Change the protection", answer,
    answerTone: r.status === "denied" ? "danger" : r.status === "approved" ? "success" : "neutral", scope, effect: policyEffect(r, policy, now),
    managerId: r.managerId ?? null, at: r.answeredAt, askedAt: r.createdAt, fields: fields.filter((f): f is [string, string] => !!f[1]),
    partial: !r.blocked && !r.managerId && r.source !== "watcher", ...(r.temporary ? { temporary: r.temporary } : {}),
  };
}

const QUIET_BY = new Set(["timeout", "away"]);

/** One answered approval (a single tool call the CLI asked about) as an answer row. */
export function approvalAnswer(a: Approval, names: Record<string, string>): AnswerRow {
  const quiet = QUIET_BY.has(a.by ?? "");
  const answer = quiet ? (a.by === "timeout" ? "Timed out" : "Not answered (away)") : a.status === "denied" ? "Denied" : a.always ? "Always" : "Allowed once";
  const object = summarizeInput(a.input ?? {});
  const what = a.kind === "question" ? "Ask you a question" : a.kind === "plan" ? "Go ahead with its plan" : `Use ${a.tool}${object ? `: ${object}` : ""}`;
  const scope: Scope = a.always ? "This project" : "This chat";
  const effect: Effect = a.always
    ? { text: "Saved as a Claude Code permission rule of this project", active: true, href: CLAUDE_RULES_HREF, linkText: "See or remove it on the Claude page" }
    : { text: a.status === "allowed" ? "Used once; nothing stays allowed" : "Nothing was allowed", active: null };
  const fields: [string, string | undefined][] = [
    ["Asked by", a.agentId ? "A worker of this manager" : "The manager"], ["Worker", a.agentId], ["Tool", a.tool], ["What", object || undefined],
    ["Your answer", answer], ["Answered by", whoAnswered(a.by, names)], ["Applies to", scope], ["Your note", a.message], ["Manager", a.managerId],
    ["Asked", fmtTime(a.createdAt)], ["Answered", a.answeredAt && fmtTime(a.answeredAt)],
  ];
  return {
    id: a.id, kind: "approval", who: { face: a.agentId ? "unknown" : "main", name: a.agentId ? "A worker" : "Manager" }, what, answer,
    answerTone: a.status === "denied" ? "danger" : quiet ? "warning" : "success", scope, effect, managerId: a.managerId, at: a.answeredAt, askedAt: a.createdAt,
    fields: fields.filter((f): f is [string, string] => !!f[1]), partial: !object && a.kind === "tool",
  };
}

/** Answered approvals and policy requests, newest first, at most 100. */
export function answerRows(approvals: readonly Approval[], requests: readonly RequestView[], names: Record<string, string>, policy: PolicyResponse | undefined, now = Date.now()): AnswerRow[] {
  const rows = [
    ...approvals.filter((a) => a.status !== "pending").map((a) => approvalAnswer(a, names)),
    ...requests.filter((r) => r.status !== "pending").map((r) => policyAnswer(r, policy, now)),
  ];
  return rows.sort((a, b) => (Date.parse(b.at ?? "") || 0) - (Date.parse(a.at ?? "") || 0)).slice(0, 100);
}

/** "Copy details" text of one answer. */
export const answerText = (r: AnswerRow): string => [...r.fields.map(([k, v]) => `${k}: ${v}`), `Status: ${r.effect.text}`, ...(r.partial ? [NOT_RECORDED] : [])].join("\n");
