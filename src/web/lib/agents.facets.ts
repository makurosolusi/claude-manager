import type { AgentRow } from "../../server/agents.types.ts";
import type { DivisionView } from "../../server/divisions.types.ts";
import type { InstalledView } from "../../server/market.types.ts";
import { AGENT_SOURCES, agentTableOptions, runCards } from "@/lib/agents.table.ts";
import { ownerLabel } from "@/lib/agents.owner.ts";
import { runClientTable, type ClientTableOptions, type ClientTableResult, type ClientTableState } from "@/lib/table.client.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    sources: { preset: "claude-manager preset", yours: "Yours", market: "Hired from market", plugin: "Hired from plugin", builtin: "Built-in", external: "Plugin or project only" },
    preset: "Preset", marketBadge: (version: string | undefined, by: string) => `Market${version ? ` v${version}` : ""} by ${by}`,
    pluginBadge: (name: string) => `Plugin ${name}`, fromFile: "Hired from a file",
    overview: "Overview", prompt: "Prompt", tools: "Tools & permissions", model: "Model & effort", source: "Source", usage: "Usage", danger: "Danger zone",
  },
  {
    sources: { preset: "Preset claude-manager", yours: "Milik Anda", market: "Direkrut dari market", plugin: "Direkrut dari plugin", builtin: "Bawaan", external: "Hanya plugin atau proyek" },
    preset: "Preset", marketBadge: (version, by) => `Market${version ? ` v${version}` : ""} dari ${by}`,
    pluginBadge: (name) => `Plugin ${name}`, fromFile: "Direkrut dari file",
    overview: "Overview", prompt: "Prompt", tools: "Tools & permissions", model: "Model & effort", source: "Source", usage: "Usage", danger: "Danger zone",
  },
);

/** Where an agent comes from, for the Source facet and the card's source badge. */
export type AgentSource = (typeof AGENT_SOURCES)[number];
export const SOURCE_LABEL: Readonly<Record<AgentSource, string>> = {
  get preset() { return SAY().sources.preset; }, get yours() { return SAY().sources.yours; }, get market() { return SAY().sources.market; },
  get plugin() { return SAY().sources.plugin; }, get builtin() { return SAY().sources.builtin; }, get external() { return SAY().sources.external; },
};

/** Source of a row: presets, hired copies (market, or plugin/file), your own, Claude Code's built-ins, or a plugin/project agent not hired yet. */
export function sourceKey(r: Pick<AgentRow, "kind" | "source" | "origin" | "hired_from">): AgentSource {
  if (r.kind === "preset") return "preset";
  if (r.hired_from) return r.hired_from.source === "market" ? "market" : "plugin";
  if (r.kind === "custom") return "yours";
  if (r.source === "builtin") return "builtin";
  return r.source === "file" && !r.origin?.project ? "yours" : "external";
}

/** Badge text of the source: "Preset", "Yours", "Market v1.2.0 by acme", "Plugin acme", "Built-in" or the owner of a plugin/project agent. */
export function sourceBadge(r: Pick<AgentRow, "name" | "kind" | "source" | "origin" | "hired_from">): string {
  const s = sourceKey(r);
  const h = r.hired_from;
  const t = SAY();
  if (s === "preset") return t.preset;
  if (s === "market") return t.marketBadge(h!.version ?? undefined, h!.ref.split("/").at(-2) ?? h!.ref);
  if (s === "plugin") return h!.source === "plugin" ? t.pluginBadge(h!.ref.split(":")[0]!) : t.fromFile;
  if (s === "builtin") return t.sources.builtin;
  return s === "yours" ? t.sources.yours : ownerLabel(r);
}

/** Market state of the pool's market-hired agents, by local name. */
export type MarketByName = ReadonlyMap<string, Pick<InstalledView, "update" | "revoked" | "edited" | "latest" | "version" | "id">>;
export const marketByName = (items: readonly InstalledView[] | undefined): MarketByName => new Map((items ?? []).map((i) => [i.name, i]));

/** True when something newer waits: a market update or a changed plugin/file upstream. */
export const hasUpdate = (r: Pick<AgentRow, "name" | "upstream_changed">, market: MarketByName): boolean => !!market.get(r.name)?.update || !!r.upstream_changed;

/** Ids of the divisions (Default included) whose roster names this agent. */
export const divisionIdsOf = (name: string, divisions: readonly Pick<DivisionView, "id" | "roster">[]): string[] =>
  divisions.filter((d) => d.roster.includes(name)).map((d) => d.id);

/** Lookups the Agents list needs beyond the row itself. */
export interface AgentsCtx { market: MarketByName; divisions: readonly Pick<DivisionView, "id" | "roster">[] }

/** Table options with the Source and Has update facets on top of the base ones. */
export const agentOptions = (ctx: AgentsCtx): ClientTableOptions<AgentRow> => ({
  ...agentTableOptions,
  facets: { ...agentTableOptions.facets, source: sourceKey, update: (r) => (hasUpdate(r, ctx.market) ? "yes" : "no") },
});

/**
 * Search, facets and sort for the list. Division is many-valued (an agent can be in several), so it filters before the
 * shared runner and counts on its own; every other facet goes through `runClientTable`.
 */
export function runAgents(rows: AgentRow[], s: ClientTableState, ctx: AgentsCtx, table: boolean): ClientTableResult<AgentRow> {
  const wanted = s.filters.division ?? [];
  const rest = { ...s, filters: { ...s.filters, division: [] } };
  const opts = agentOptions(ctx);
  const ids = new Map(rows.map((r) => [r.name, divisionIdsOf(r.name, ctx.divisions)]));
  const inDivision = (r: AgentRow) => !wanted.length || wanted.some((id) => ids.get(r.name)!.includes(id));
  const kept = rows.filter(inDivision);
  const out = table ? runClientTable(kept, rest, opts) : runCards(kept, rest, opts);
  const division = new Map<string, number>();
  for (const r of runClientTable(rows, { ...rest, page: 1, size: Number.MAX_SAFE_INTEGER }, opts).filtered) {
    for (const id of ids.get(r.name)!) division.set(id, (division.get(id) ?? 0) + 1);
  }
  // The other facets' counts come from `out`, so they already respect the division filter.
  return { ...out, counts: { ...out.counts, division } };
}

/** Saved Grid | List choice of the Agents list. */
export const LAYOUT_KEY = "cm-agents-layout";
export type AgentsLayout = "grid" | "list";
export function loadLayout(): AgentsLayout {
  try {
    return localStorage.getItem(LAYOUT_KEY) === "list" ? "list" : "grid";
  } catch {
    return "grid"; // storage blocked (private window): the default is fine
  }
}
export function saveLayout(l: AgentsLayout): void {
  try {
    localStorage.setItem(LAYOUT_KEY, l);
  } catch (e) {
    console.warn("agents: could not save the layout choice", e);
  }
}

/** Tabs of the agent page, in order; `?tab=` picks one. */
export const DETAIL_TABS = [
  { id: "overview", get label() { return SAY().overview; } }, { id: "prompt", get label() { return SAY().prompt; } },
  { id: "tools", get label() { return SAY().tools; } }, { id: "model", get label() { return SAY().model; } },
  { id: "source", get label() { return SAY().source; } }, { id: "usage", get label() { return SAY().usage; } }, { id: "danger", get label() { return SAY().danger; } },
] as const;
export type DetailTab = (typeof DETAIL_TABS)[number]["id"];
/** The open detail tab; unknown values fall back to Overview. */
export const detailTab = (params: URLSearchParams): DetailTab => DETAIL_TABS.find((t) => t.id === params.get("tab"))?.id ?? "overview";

/** True when removing this agent needs the owner to type its name: a hired copy (it came from someone else and may be hard to get back). */
export const needsTypedConfirm = (r: Pick<AgentRow, "hired_from">): boolean => !!r.hired_from;

/** What a remove does: "fire" a market copy, "delete" one you own or hired from a plugin/file; null when it can't be removed here. */
export function removeKind(r: Pick<AgentRow, "kind" | "hired_from">): "fire" | "delete" | null {
  if (r.kind !== "custom") return null;
  return r.hired_from?.source === "market" ? "fire" : "delete";
}

/** First free `<name>-copy`, `<name>-copy-2`… for a duplicate. */
export function copyName(name: string, taken: ReadonlySet<string>): string {
  const base = `${name}-copy`;
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

/** Roster changes for `names`: `want` maps a division id to in (true) or out (false); divisions not in `want` or already right are omitted. */
export function rosterPlan(names: readonly string[], divisions: readonly Pick<DivisionView, "id" | "roster">[], want: ReadonlyMap<string, boolean>): { id: string; assign: string[]; unassign: string[] }[] {
  return divisions.filter((d) => want.has(d.id)).flatMap((d) => {
    const on = want.get(d.id)!;
    const assign = on ? names.filter((n) => !d.roster.includes(n)) : [];
    const unassign = on ? [] : names.filter((n) => d.roster.includes(n));
    return assign.length || unassign.length ? [{ id: d.id, assign, unassign }] : [];
  });
}
