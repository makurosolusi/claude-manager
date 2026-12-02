import type { ManagerRecord } from "../../host/host.types.ts";
import type { DecisionRecord } from "../../policy/decisions.log.ts";
import type { DivisionCreateBody, DivisionView } from "../../server/divisions.types.ts";
import { freeId, idFromName } from "./divisions.view.ts";

/** Sections of a division page, in tab order; `?tab=` carries the id. */
export const DIVISION_TABS = [
  { id: "overview", label: "Overview" }, { id: "team", label: "Team" }, { id: "projects", label: "Projects" }, { id: "settings", label: "Settings" },
] as const;
export type DivisionTab = (typeof DIVISION_TABS)[number]["id"];

/** The open tab from `?tab=`: Overview when missing or unknown, and never Settings on Default (it has none). */
export function tabOf(params: URLSearchParams, implicit: boolean): DivisionTab {
  const t = DIVISION_TABS.find((x) => x.id === params.get("tab"))?.id ?? "overview";
  return implicit && t === "settings" ? "overview" : t;
}

export type DivisionSortKey = "name" | "agents" | "active";
export const DIVISION_SORTS: { id: DivisionSortKey; label: string }[] = [
  { id: "name", label: "Name" }, { id: "agents", label: "Most agents" }, { id: "active", label: "Recently active" },
];

/** Divisions whose name or purpose contains `q` (case-insensitive). */
export function filterDivisions<T extends Pick<DivisionView, "name" | "purpose">>(items: readonly T[], q: string): T[] {
  const needle = q.trim().toLowerCase();
  return needle ? items.filter((d) => `${d.name} ${d.purpose}`.toLowerCase().includes(needle)) : [...items];
}

/** Newest manager activity (event or start) per division agent; divisions store no edit time, so this is what "Recently active" sorts by. */
export function lastActiveByAgent(rows: readonly Pick<ManagerRecord, "agent" | "lastEventAt" | "createdAt">[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of rows) {
    const at = m.lastEventAt ?? m.createdAt;
    if (at > (out.get(m.agent) ?? "")) out.set(m.agent, at);
  }
  return out;
}

/** Divisions sorted by `key`; Default always stays first, ties fall back to the name. */
export function sortDivisions<T extends Pick<DivisionView, "name" | "roster" | "implicit" | "agent">>(items: readonly T[], key: DivisionSortKey, active: ReadonlyMap<string, string> = new Map()): T[] {
  const byName = (a: T, b: T) => a.name.localeCompare(b.name);
  const cmp: Record<DivisionSortKey, (a: T, b: T) => number> = {
    name: byName,
    agents: (a, b) => b.roster.length - a.roster.length || byName(a, b),
    active: (a, b) => (active.get(b.agent) ?? "").localeCompare(active.get(a.agent) ?? "") || byName(a, b),
  };
  return [...items].sort((a, b) => Number(b.implicit) - Number(a.implicit) || cmp[key](a, b));
}

/** Create body of a copy of `d`: "<name> copy" with a free id, same team, look, purpose, rules and scope. */
export function copyBody(d: DivisionView, taken: ReadonlySet<string>, takenNames: ReadonlySet<string>): DivisionCreateBody {
  let name = `${d.name} copy`;
  for (let n = 2; takenNames.has(name); n++) name = `${d.name} copy ${n}`;
  return {
    id: freeId(idFromName(name), taken), name, purpose: d.purpose, roster: [...d.roster], manager: d.manager,
    ...(d.template ? { template: d.template } : {}), ...(d.icon ? { icon: d.icon } : {}), ...(d.color ? { color: d.color } : {}),
    ...(d.rules ? { rules: d.rules } : {}), ...(d.scope ? { scope: d.scope } : {}),
  };
}

/** Delete is armed only once the typed text is the division's name (surrounding spaces ignored, case kept). */
export const deleteArmed = (typed: string, name: string): boolean => typed.trim() === name.trim();

/** Decisions taken by the managers `ids` (a division's), in log order (newest first). */
export const divisionActivity = (items: readonly DecisionRecord[], ids: readonly string[]): DecisionRecord[] =>
  items.filter((r) => !!r.managerId && ids.includes(r.managerId));
