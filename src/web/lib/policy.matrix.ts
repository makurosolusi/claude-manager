import { CAPABILITIES } from "../../policy/policy.presets.ts";
import type { Capability, Decision } from "../../policy/policy.types.ts";
import type { PolicyRow } from "../../server/policy.types.ts";

export type RowPatch = Partial<Record<Capability, Decision>>;

/** UI words for the stored decisions; `deny` stays the stored value and shows as "Block". */
export const DECISION_LABEL: Record<Decision, string> = { allow: "Allow", ask: "Ask", deny: "Block", default: "Default" };
/** Short noun per capability, used in one-line summaries. */
export const CAP_NOUN: Record<Capability, string> = {
  read: "reads", edit: "edits", test: "tests", shell: "shell", web: "web", agents: "agents", git: "git", push: "push", mcp: "MCP", secrets: "secrets", control: "claude-manager settings", delete: "folder deletes",
};
/** Plain name of each capability (narrow matrix, checkboxes, temporary permissions). */
export const CAP_PLAIN: Record<Capability, string> = {
  read: "Read files", edit: "Edit files", test: "Run tests", shell: "Run shell commands", web: "Use the web", agents: "Start agents", git: "Use git (local)",
  push: "Push and publish", mcp: "Use MCP tools", secrets: "Secrets (.env, keys)", control: "Change claude-manager settings",
  delete: "Delete folders",
};
/** Matrix column header; `control` and `delete` are shortened to fit and carry CAP_TIP as their tooltip. */
export const CAP_HEAD: Record<Capability, string> = {
  read: "Read", edit: "Edit", test: "Test", shell: "Shell", web: "Web", agents: "Agents", git: "Git", push: "Push", mcp: "MCP", secrets: CAP_PLAIN.secrets, control: "Settings",
  delete: "Delete",
};
/** Tooltip for the shortened column headers. */
export const CAP_TIP: Partial<Record<Capability, string>> = { control: CAP_PLAIN.control, delete: "Delete folders (rm -r)" };
/** Infinitive after "Allow coder to …". */
export const CAP_VERB: Record<Capability, string> = {
  read: "read files", edit: "edit files", test: "run tests", shell: "run shell commands", web: "use the web", agents: "start agents", git: "use git",
  push: "push", mcp: "use MCP tools", secrets: "read secrets", control: "change claude-manager settings", delete: "delete folders",
};
/** Gerund after "was stopped from …". */
export const CAP_DOING: Record<Capability, string> = {
  read: "reading files", edit: "editing files", test: "running tests", shell: "running shell commands", web: "using the web", agents: "starting agents", git: "using git",
  push: "pushing", mcp: "using MCP tools", secrets: "reading secrets", control: "changing claude-manager settings", delete: "deleting folders",
};
const SUMMARY_VERB: Record<Capability, string> = {
  read: "Reads files", edit: "Edits code", test: "runs tests", shell: "runs shell", web: "uses the web", agents: "spawns agents",
  git: "commits locally", push: "pushes", mcp: "uses MCP tools", secrets: "reads secrets", control: "changes claude-manager settings", delete: "deletes folders",
};

/** Capabilities whose Allow is confirmed before it is saved: the ones that start as Ask or Block. */
export const CONFIRM_ALLOW_CAPS: readonly Capability[] = ["push", "secrets", "control", "delete"];
export const needsConfirm = (cap: Capability, d: Decision): boolean => d === "allow" && CONFIRM_ALLOW_CAPS.includes(cap);
const ALLOW_WHAT: Partial<Record<Capability, string>> = {
  push: "push, publish, deploy and release",
  secrets: "read secrets such as .env files and credentials",
  control: "change claude-manager itself (its CLI, service and policy)",
  delete: "delete whole folders (rm -r)",
};
/** Confirm title, body and button label for Allow on `cap` for `row`. */
export const allowConfirm = (row: string, cap: Capability): { title: string; body: string; confirm: string } => ({
  title: `Allow ${row} to ${CAP_VERB[cap]}?`,
  body: `${row} will ${ALLOW_WHAT[cap] ?? CAP_VERB[cap]} without asking you. Nothing overrides an Allow. You can set it back to Ask at any time.`,
  confirm: `Allow ${row} to ${CAP_VERB[cap]}`,
});

/** "Allow" or "Allow (edited)": the effective decision and whether it comes from a preset or an override. */
export function effectiveLabel(row: PolicyRow, cap: Capability): string {
  const c = row.cells[cap];
  return c.source === "override" ? `${DECISION_LABEL[c.decision]} (edited)` : DECISION_LABEL[c.decision];
}

const capsWith = (row: PolicyRow, d: Decision) => CAPABILITIES.filter((c) => row.cells[c].decision === d);

/** Plain-language row summary, e.g. "Reads files, edits code, runs tests, asks before git, shell". */
export function summarizeRow(row: PolicyRow): string {
  const allow = capsWith(row, "allow").map((c) => SUMMARY_VERB[c].replace(/^./, (ch) => ch.toLowerCase()));
  const ask = capsWith(row, "ask").map((c) => CAP_NOUN[c]);
  const deny = capsWith(row, "deny").map((c) => CAP_NOUN[c]);
  const parts = [...allow];
  if (ask.length) parts.push(`asks before ${ask.join(", ")}`);
  if (deny.length) parts.push(`never ${deny.join(", ")}`);
  if (!parts.length) return "Follows Claude Code defaults";
  return parts.join(", ").replace(/^./, (ch) => ch.toUpperCase());
}

/** Count line for the narrow-screen row header, e.g. "4 allow · 3 ask · 1 block" (zero counts omitted). */
export function countLine(row: PolicyRow): string {
  const parts = (["allow", "ask", "deny"] as const).map((d) => [capsWith(row, d).length, DECISION_LABEL[d].toLowerCase()] as const).filter(([n]) => n > 0);
  return parts.length ? parts.map(([n, d]) => `${n} ${d}`).join(" · ") : "all default";
}

const KIND_RANK: Record<PolicyRow["kind"], number> = { main: 0, preset: 1, custom: 1, unknown: 2 };
const TIER_RANK: Record<string, number> = { think: 0, work: 1, basic: 2 };

/** Display order: main, then roles by tier (optional `tiers` map, row → tier) and name, then unknown. */
export function rowsForDisplay(rows: PolicyRow[], tiers: Record<string, string | undefined> = {}): PolicyRow[] {
  const rank = (r: PolicyRow) => (KIND_RANK[r.kind] === 1 ? TIER_RANK[tiers[r.row] ?? ""] ?? 3 : 0);
  return [...rows].sort((a, b) =>
    KIND_RANK[a.kind] - KIND_RANK[b.kind] || rank(a) - rank(b) || a.row.localeCompare(b.row));
}
