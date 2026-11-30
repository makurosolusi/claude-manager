import type { Capability, Decision, PolicyMatrix, Protect } from "../../policy/policy.types.ts";
import { CAPABILITIES } from "../../policy/policy.presets.ts";
import type { AuditRow, PolicyRow } from "../../server/policy.types.ts";

/** UI words for the stored decisions; `deny` shows as "Block". */
export const DECISION_LABEL: Record<Decision, string> = { allow: "Allow", ask: "Ask", deny: "Block", default: "Default" };
/** Plain name of each capability. */
export const CAP_PLAIN: Record<Capability, string> = {
  read: "Read files", edit: "Edit files", test: "Run tests", shell: "Run shell commands", web: "Use the web", agents: "Start agents", git: "Use git (local)",
  push: "Push and publish", mcp: "Use MCP tools", secrets: "Secrets (.env, keys)", control: "Change this protection", delete: "Delete folders",
};
/** Infinitive after "Manager let coder …". */
export const CAP_VERB: Record<Capability, string> = {
  read: "read files", edit: "edit files", test: "run tests", shell: "run shell commands", web: "use the web", agents: "start agents", git: "use git",
  push: "push", mcp: "use MCP tools", secrets: "use secret files", control: "change the protection", delete: "delete folders",
};
const CAP_PAST: Partial<Record<Capability, string>> = { push: "pushed or published", delete: "deleted a folder", secrets: "used a secret file" };

export const PROTECT_MODES: readonly Protect[] = ["off", "ask", "manager"];
/** Title and one sentence per mode. */
export const PROTECT_TEXT: Record<Protect, [title: string, text: string]> = {
  off: ["Off", "Nothing is asked or blocked; you see what happened below."],
  ask: ["Ask me", "You are asked before a push or release, a folder delete, a secret file, or a change to this protection."],
  manager: ["Let the manager decide", "A worker needs its manager's OK for those; your own session asks you."],
};
export const modeSaved = (mode: Protect, undone: boolean): string => `${undone ? "Undone" : "Done"} · Protection: ${PROTECT_TEXT[mode][0]}`;

export interface HandCell { row: string; cap: Capability; decision: Decision }
/** The cells the owner set by hand, in row and capability order. */
export const handSet = (rows: readonly PolicyRow[]): HandCell[] =>
  rows.flatMap((r) => CAPABILITIES.filter((c) => r.cells[c].source === "override").map((cap) => ({ row: r.row, cap, decision: r.cells[cap].decision })));
/** `overrides` with one cell set, or removed (null). */
export function withCell(overrides: PolicyMatrix, row: string, cap: Capability, decision: Decision | null): PolicyMatrix {
  const { [cap]: _old, ...rest } = overrides[row] ?? {};
  const { [row]: _row, ...others } = overrides;
  const cells = decision ? { ...rest, [cap]: decision } : rest;
  return Object.keys(cells).length ? { ...others, [row]: cells } : others;
}
/** "main" and "unknown" as the owner knows them. */
export const agentLabel = (row: string): string => (row === "main" ? "Your session" : row === "unknown" ? "Any other agent" : row);

/** What one recorded row says, as a sentence without its time. */
export function noticeText(r: Pick<AuditRow, "role" | "cap" | "decision" | "rule">): string {
  const who = r.role === "unknown" ? "An agent" : agentLabel(r.role);
  if (r.rule.startsWith("manager-change:")) {
    const what = r.rule.slice("manager-change:".length);
    return r.decision === "error" ? `A manager could not change ${what}` : `A manager changed ${what}`;
  }
  if (r.rule === "notice:two-writers") return "A session was opened twice; both write the same conversation";
  if (r.rule === "worker:drain") return `${who} was stopped, as you asked`;
  const cap = r.cap && Object.hasOwn(CAP_VERB, r.cap) ? (r.cap as Capability) : null;
  const verb = cap ? CAP_VERB[cap] : "go on";
  switch (r.decision) {
    case "notice": return `${who} ${(cap && CAP_PAST[cap]) ?? `did: ${verb}`}`;
    case "ask": return `${who} asked you to ${verb}`;
    case "deny": return r.rule.startsWith("to-manager:") ? `${who} was sent to its manager to ${verb}` : `${who} was not allowed to ${verb}`;
    case "allow": return `${who} was allowed to ${verb}${r.rule.startsWith("order") || r.rule === "owner-order" ? " by your order" : ""}`;
    case "block": return `${who} was sent back to work`;
    default: return `${who}: ${r.rule}`;
  }
}
