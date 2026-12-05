import type { Capability, Decision, PolicyMatrix, Protect } from "../../policy/policy.types.ts";
import { CAPABILITIES } from "../../policy/policy.presets.ts";
import type { AuditRow, PolicyRow } from "../../server/policy.types.ts";
import { botName, managerPersona } from "./bot.persona.ts";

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

/** [done, tried] per change a manager makes through claude-manager (`manager-change:<op id>`). Ops not listed read "made a change (<area>)". */
const CHANGE_TEXT: Readonly<Record<string, [done: string, base: string]>> = {
  "managers.start": ["started a manager", "start a manager"], "managers.stop": ["stopped a manager", "stop a manager"],
  "managers.resume": ["resumed a manager", "resume a manager"], "managers.continue": ["continued a session as a manager", "continue a session as a manager"],
  "managers.message": ["sent a manager a message", "send a manager a message"], "managers.interrupt": ["interrupted a manager", "interrupt a manager"],
  "managers.rename": ["renamed a manager", "rename a manager"], "managers.forget": ["removed a manager from the list", "remove a manager from the list"],
  "managers.dismiss": ["dismissed a manager's card", "dismiss a manager's card"], "managers.division": ["moved a manager to another division", "move a manager to another division"],
  "managers.mode": ["changed a manager's mode", "change a manager's mode"], "managers.model": ["changed a manager's model", "change a manager's model"],
  "managers.default": ["changed the default manager", "change the default manager"], "managers.self-work": ["changed whether a manager works by itself", "change whether a manager works by itself"],
  "managers.checkpoint": ["saved a manager checkpoint", "save a manager checkpoint"], "managers.host-start": ["started the host", "start the host"],
  "agents.create": ["created an agent", "create an agent"], "agents.edit": ["edited an agent", "edit an agent"], "agents.delete": ["deleted an agent", "delete an agent"],
  "agents.enable": ["turned an agent on", "turn an agent on"], "agents.disable": ["turned an agent off", "turn an agent off"],
  "budget.set": ["changed the daily budget", "change the daily budget"], "budget.add": ["added to today's budget", "add to today's budget"],
  "tiers.set": ["changed which model a tier uses", "change which model a tier uses"],
  "policy.delegation": ["changed what managers may allow", "change what managers may allow"], "policy.revoke-all": ["took back every grant", "take back every grant"],
  "workers.stop-all": ["stopped every worker", "stop every worker"], "machine.kill": ["stopped a process", "stop a process"], "machine.trash": ["moved files to the trash", "move files to the trash"],
  "service.install": ["installed the background service", "install the background service"], "service.restart": ["restarted the background service", "restart the background service"],
};

/** A manager's change in plain words: "started a manager", "changed the setting dashboardHost", or "made a change (brain)". */
export function changeWords(op: string, failed = false): string {
  const known = CHANGE_TEXT[op];
  if (known) return failed ? `could not ${known[1]}` : known[0];
  const setting = /^config\.(.+)$/.exec(op)?.[1];
  if (setting) return failed ? `could not change the setting ${setting}` : `changed the setting ${setting}`;
  const area = op.split(".")[0] || op;
  return failed ? `could not make a change (${area})` : `made a change (${area})`;
}

/** Who did it in a sentence: the persona nickname ("Cody"), "Your session" for main, "An agent" when unknown. */
const whoName = (role: string): string => (role === "unknown" ? "An agent" : role === "main" ? agentLabel(role) : botName(role));

/** Who made a manager change: "Max (frontend manager)" when the row names its agent, else "A manager" (rows before this was recorded). */
export function changeWho(agent: string | undefined): string {
  if (!agent) return "A manager";
  const m = managerPersona(agent);
  return `${m.nickname} (${m.title})`;
}

/** What one recorded row says, as a sentence without its time. */
export function noticeText(r: Pick<AuditRow, "role" | "cap" | "decision" | "rule"> & { detail?: AuditRow["detail"] }): string {
  const who = whoName(r.role);
  if (r.rule.startsWith("manager-change:")) return `${changeWho(r.detail?.agent)} ${changeWords(r.rule.slice("manager-change:".length), r.decision === "error")}`;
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
