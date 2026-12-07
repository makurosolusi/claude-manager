import type { AgentRow, AgentUseRow } from "../../server/agents.types.ts";
import type { DivisionView } from "../../server/divisions.types.ts";
import { agentTableOptions } from "@/lib/agents.table.ts";
import { claudeHref } from "@/lib/claude.params.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { runClientTable } from "@/lib/table.client.ts";
import type { TableState } from "@/lib/table.query.ts";
import { fmtModel } from "@/lib/format.ts";
import { BUILTIN_AGENT_INFO } from "../../roles/roles.builtins.ts";
import type { SmartSettings } from "../../config/config.smart.ts";
import type { Tier } from "../../config/config.store.ts";

/** Tabs of the Agents page: agents on a team, agents you could add to one, and usage by role and model. */
export const AGENT_TABS = [
  { id: "team", label: "My team", noun: "agents on your team", about: "Agents on a team: Default or a division." },
  { id: "available", label: "Available", noun: "agents you can hire or add", about: "Installed but on no team, plus Claude Code built-ins and plugin or project agents. Add one to a team to hire it." },
  { id: "usage", label: "Usage", noun: "roles", about: "Spend and usage by agent role and model." },
] as const;
export type AgentTab = (typeof AGENT_TABS)[number]["id"];
/** Tab ids of older links, now inside Available. */
const OLD_TABS = new Set(["builtin", "plugins"]);

/** Names on a team: every division's roster (Default included) plus each division's manager role. */
export const teamNames = (divisions: readonly Pick<DivisionView, "roster" | "manager">[]): ReadonlySet<string> =>
  new Set(divisions.flatMap((d) => [d.manager, ...d.roster]));

/** An agent on a team is in My team; everything else (installed but unassigned, built-ins, plugin and project agents) is Available. */
export const agentTab = (r: Pick<AgentRow, "name">, onTeam: ReadonlySet<string>): Exclude<AgentTab, "usage"> =>
  onTeam.has(r.name) ? "team" : "available";

/** Rows of a tab. Available drops originals already hired (their copy shows instead) and, unless privacy mode is known off, external rows. */
export const tabRows = (items: readonly AgentRow[], tab: Exclude<AgentTab, "usage">, onTeam: ReadonlySet<string>, hiredAs: ReadonlyMap<string, string>, privacy: boolean | undefined): AgentRow[] =>
  items.filter((r) => agentTab(r, onTeam) === tab && (tab === "team" || (!hiredAs.has(r.name) && (privacy === false || r.kind !== "external"))));

/** Pool agents (presets, yours, hired) on a team or not: the manager header and tier lanes show these, never built-ins or loose files. */
export const poolRows = (items: readonly AgentRow[]): AgentRow[] => items.filter((r) => r.kind !== "external");

/** The open tab: `?tab=` (old Built-in and Plugins links open Available), else the first tab an old filter or search link matches, else My team. */
export function openTab(params: URLSearchParams, rows: AgentRow[], state: TableState, onTeam: ReadonlySet<string>): AgentTab {
  if (OLD_TABS.has(params.get("tab") ?? "")) return "available";
  const named = AGENT_TABS.find((t) => t.id === params.get("tab"));
  if (named) return named.id;
  if (!state.q && !Object.values(state.filters).some((f) => f.length)) return "team";
  const hits = new Set(runClientTable(rows, state, agentTableOptions).filtered.map((r) => agentTab(r, onTeam)));
  return AGENT_TABS.find((t) => t.id !== "usage" && hits.has(t.id))?.id ?? "team";
}

/** Count, requests and cost of one tab's agents; tabs are never added together. */
export const tabTotals = (rows: readonly AgentRow[]) => ({
  count: rows.length,
  requests: rows.reduce((n, r) => n + r.usage.requests, 0),
  cost: rows.reduce((n, r) => n + r.usage.cost_usd, 0),
  unpriced: rows.reduce((n, r) => n + r.usage.unpriced, 0),
});

type Owned = Pick<AgentRow, "name" | "kind" | "source" | "origin"> & Partial<Pick<AgentRow, "hired_from">>;
/** Market and author of a market-hired copy (ref `<market>/<author>/<name>`); null for anything else. */
const marketHire = (r: Owned): { market: string; author: string } | null => {
  const h = r.hired_from;
  if (h?.source !== "market") return null;
  const parts = h.ref.split("/");
  return { market: parts[0]!, author: parts.at(-2) ?? parts[0]! };
};
const pluginOf = (r: Owned) => r.origin?.plugin ?? r.name.split(":")[0]!;

/** Who the agent belongs to, as its badge says it. */
export function ownerLabel(r: Owned): string {
  const hire = marketHire(r);
  if (hire) return `Hired from ${hire.market} (${hire.author})`;
  if (r.kind === "preset") return "claude-manager";
  if (r.kind === "custom") return "Yours";
  if (r.source === "builtin") return "Claude Code";
  if (r.source === "plugin") return `Plugin: ${pluginOf(r)}`;
  if (r.source === "file") return r.origin?.project ? `Project: ${r.origin.project}` : "Yours";
  return "Owner unknown";
}

/** What the agent is for; never blank. */
export function purposeText(r: Pick<AgentRow, "description" | "source">): string {
  if (r.description) return r.description;
  return r.source === "builtin" || r.source === "unknown" ? "No description from Claude Code" : "No description in its file";
}

/** The model in plain words. */
export function modelText(r: Pick<AgentRow, "pin" | "tier" | "alias" | "model_id" | "source" | "origin">): string {
  if (r.pin) return `Always ${fmtModel(r.model_id ?? r.pin)}`;
  if (r.tier) return `${r.model_id ? fmtModel(r.model_id) : r.alias}, the model of the ${r.tier} tier`;
  if ((r.source === "plugin" || r.source === "unknown") && !r.origin) return "Not known, its file was not found";
  return !r.alias || r.alias === "inherit" ? "Same model as the session that starts it" : `Always ${r.alias}`;
}

/** Active, Off or Unknown, with why when it is not plainly active. */
export function statusText(r: Pick<AgentRow, "kind" | "source" | "status" | "denied" | "scopes" | "origin">): { word: "Active" | "Off" | "Unknown"; why: string | null } {
  if (r.status === "disabled") return { word: "Off", why: "turned off in claude-manager" };
  if (r.denied) return { word: "Off", why: "blocked in your Claude Code settings" };
  if (r.kind !== "external" && !r.scopes.some((s) => s.state !== "missing")) return { word: "Off", why: "its file is not installed, run claude-manager install" };
  if (r.source === "plugin" && !r.origin) return { word: "Unknown", why: "seen in usage, but its plugin is not enabled in your user settings" };
  if (r.source === "unknown") return { word: "Unknown", why: "seen in usage, but no file was found" };
  return { word: "Active", why: null };
}

export interface Answer { yes: boolean; why: string }
/** "no, because it is part of Claude Code." */
export const answerText = (a: Answer): string => `${a.yes ? "yes" : "no"}, because ${a.why}.`;
/** Why an agent claude-manager does not manage can't be changed here. */
function foreign(r: Owned): string {
  if (r.source === "builtin") return "it is part of Claude Code";
  if (r.source === "plugin") return `the plugin ${pluginOf(r)} owns it`;
  if (r.source === "file") return r.origin?.project ? `it belongs to the repository ${r.origin.project}` : "it is your own file, made outside claude-manager. Change the file directly";
  return "its file was not found";
}
/** Hex digits of a sha256 shown in the UI. */
const SHORT_SHA = 12;
const READ_ONLY ="the dashboard is read-only";

/** "Edit: yes/no, because ...". */
export function editAnswer(r: Owned, write: boolean): Answer {
  if (r.kind === "external") return { yes: false, why: foreign(r) };
  if (!write) return { yes: false, why: READ_ONLY };
  if (marketHire(r)) return { yes: true, why: "it is your hired copy. Edits mark it as edited, and an update from the market then asks Keep mine or Take update" };
  return { yes: true, why: r.kind === "custom" ? "you made it" : "it is a claude-manager preset and keeps your changes" };
}

/** "Delete: yes/no, because ...". */
export function deleteAnswer(r: Owned, write: boolean): Answer {
  if (r.kind === "external") return { yes: false, why: foreign(r) };
  if (r.kind === "preset") return { yes: false, why: "it ships with claude-manager. Turn it off instead" };
  if (marketHire(r)) return write ? { yes: true, why: "firing it removes your hired copy" } : { yes: false, why: READ_ONLY };
  return write ? { yes: true, why: "you made it" } : { yes: false, why: READ_ONLY };
}

/** Where to change a plugin's or project's agent; null when no page can open it. */
export function ownerLink(r: Owned): { label: string; href: string } | null {
  if (r.kind !== "external") return null;
  if (r.source === "plugin") return { label: "Open in plugin", href: claudeHref("plugins", undefined, pluginOf(r)) };
  return r.source === "file" && r.origin?.project ? { label: "Open in project", href: hashHref("/projects", { q: r.origin.project }) } : null;
}

/** "Hired from acme" for a hired agent: the plugin of a `plugin:agent` ref, the file name of a file ref, the market ref; null when it was not hired. */
export function hiredLabel(r: Pick<AgentRow, "hired_from">): string | null {
  const h = r.hired_from;
  if (!h) return null;
  // A `.agent` file has no path or market: "agent-file:<name>" only tells claude-manager's copies apart (AGENT_FILE_REF in agents.upstream.ts, which the page cannot import).
  if (h.source === "file" && h.ref.startsWith("agent-file:")) return "From a file";
  const from = h.source === "plugin" ? h.ref.split(":")[0]! : h.source === "file" ? h.ref.split("/").at(-1)!.replace(/\.md$/, "") : h.ref;
  return `Hired from ${from}`;
}

/** "Hired from acme · v1.2.0 · sha256 1a2b3c4d5e6f" for the detail page: source, pinned version (market) and the short hash of what was copied; null when not hired. */
export function hiredDetail(r: Pick<AgentRow, "hired_from">): string | null {
  const label = hiredLabel(r);
  if (!label) return null;
  const { version, sha256 } = r.hired_from!;
  return [label, version && `v${version}`, sha256 && `sha256 ${sha256.slice(0, SHORT_SHA)}`].filter(Boolean).join(" · ");
}

/** Original name → name of its hired copy, so the plugin or project row can say "Hired as <name>". */
export function hiredAsMap(rows: readonly AgentRow[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const copy of rows) {
    const h = copy.hired_from;
    if (!h || h.source === "market") continue;
    const original = rows.find((r) => r.kind === "external" && (h.source === "plugin" ? r.name === h.ref : r.origin?.path === h.ref));
    if (original) out.set(original.name, copy.name);
  }
  return out;
}

/** Agents that fit side by side. */
export const MAX_COMPARE = 3;
/** Names in `?compare=a,b,c`: distinct, at most MAX_COMPARE. */
export const parseCompare = (params: URLSearchParams): string[] =>
  [...new Set(params.getAll("compare").flatMap((v) => v.split(",")).filter(Boolean))].slice(0, MAX_COMPARE);
/** `names` with `name` added or removed; a fourth is ignored. */
export const toggleCompare = (names: readonly string[], name: string): string[] =>
  names.includes(name) ? names.filter((n) => n !== name) : names.length < MAX_COMPARE ? [...names, name] : [...names];

/** Uses per agent, newest first as the API sends them. */
export function usesByAgent(items: readonly AgentUseRow[]): Map<string, AgentUseRow[]> {
  const out = new Map<string, AgentUseRow[]>();
  for (const u of items) out.set(u.agent, [...(out.get(u.agent) ?? []), u]);
  return out;
}

/** One line when routing changes a built-in agent's model in manager sessions (mirrors spawnModel in src/mod/register.js); null otherwise. */
export function routedText(r: Pick<AgentRow, "name" | "source" | "kind">, routing: SmartSettings["routing"] | undefined, tiers: Record<Tier, string> | undefined): string | null {
  const tier = r.kind === "external" && r.source === "builtin" ? BUILTIN_AGENT_INFO[r.name]?.managerRoute : undefined;
  if (!tier || !routing || routing === "off" || !tiers?.[tier]) return null;
  return `In manager sessions, ${routing} routing runs it on ${fmtModel(tiers[tier])} (the ${tier} tier), not the session's model. Change it on the Budget page.`;
}
