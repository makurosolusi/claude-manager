import type { DivisionView, PoolAgent } from "../../server/divisions.types.ts";
import { personaOf } from "../../roles/roles.persona.ts";
import { changeRoster, type DivisionWrite } from "./divisions.client.ts";
import { agentsText, jobOf } from "./divisions.view.ts";
import { hashHref } from "./hash.route.ts";

/** One team member as the Team tab shows it (grid card and list row). */
export interface Member {
  name: string;
  /** Persona nickname of a preset ("Cody"), else the name. */
  nickname: string;
  job: string;
  /** Tier the agent runs at; null for Claude Code built-ins. */
  tier: string | null;
  /** Pinned model, which wins over the tier; null when none. */
  model: string | null;
  on: boolean;
  builtin: boolean;
  /** Security team label ("red", "blue"...), when the division gives one. */
  label: string | null;
}

export type MemberSortKey = "name" | "model" | "state";
export interface MemberSort { key: MemberSortKey; dir: "asc" | "desc" }
export const DEFAULT_MEMBER_SORT: MemberSort = { key: "name", dir: "asc" };

/** Team members in roster order; an agent missing from the pool still shows (by name, turned off). */
export function membersOf(d: Pick<DivisionView, "roster" | "labels">, pool: readonly PoolAgent[]): Member[] {
  const byName = new Map(pool.map((p) => [p.name, p]));
  return d.roster.map((name) => {
    const p = byName.get(name);
    const builtin = p?.kind === "builtin";
    return {
      name, nickname: personaOf(name, p?.kind === "preset" ? "preset" : "custom").nickname,
      job: p ? jobOf(p) : "", tier: p?.tier ?? null, model: p?.model ?? null, on: !!p && !p.disabled, builtin, label: d.labels[name] ?? null,
    };
  });
}

/** Model chip text: the pinned model, else the tier, else "Built-in". */
export const modelChip = (m: Pick<Member, "tier" | "model" | "builtin">): string => m.model ?? m.tier ?? (m.builtin ? "Built-in" : "Unknown");

/** Members whose name, nickname or job contains `q` (case-insensitive). */
export function filterMembers(rows: readonly Member[], q: string): Member[] {
  const needle = q.trim().toLowerCase();
  return needle ? rows.filter((m) => `${m.name} ${m.nickname} ${m.job}`.toLowerCase().includes(needle)) : [...rows];
}

const SORT_VALUE: Record<MemberSortKey, (m: Member) => string> = { name: (m) => m.name, model: modelChip, state: (m) => (m.on ? "on" : "off") };

/** Members sorted by `sort`; ties keep the name order. */
export function sortMembers(rows: readonly Member[], sort: MemberSort): Member[] {
  const v = SORT_VALUE[sort.key];
  const sign = sort.dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => sign * v(a).localeCompare(v(b)) || a.name.localeCompare(b.name));
}

/** The agent's own page. */
export const agentHref = (name: string): string => hashHref(`/agents/${encodeURIComponent(name)}`);

/** Title, body and button of the confirm before removing `names` from the division. */
export function removeConfirm(names: readonly string[], division: string): { title: string; body: string; confirm: string } {
  const who = names.length === 1 ? names[0]! : agentsText(names.length);
  const they = names.length === 1 ? "it" : "them";
  return {
    title: `Remove ${who} from ${division}?`,
    body: `Its manager can no longer delegate to ${they}. The agent${names.length === 1 ? " stays" : "s stay"} in your pool.`,
    confirm: names.length === 1 ? "Remove" : `Remove ${agentsText(names.length)}`,
  };
}

/** Removes `names` from the division; the success notice carries Undo, which puts them back. */
export function removeMembers(onWrite: DivisionWrite, d: Pick<DivisionView, "id" | "name">, names: readonly string[]): Promise<boolean> {
  const who = names.length === 1 ? names[0]! : agentsText(names.length);
  return onWrite((etag) => changeRoster(d.id, { unassign: [...names] }, etag), () => ({
    tone: "success", text: `Removed ${who} from ${d.name}.`,
    undo: () => void onWrite((etag) => changeRoster(d.id, { assign: [...names] }, etag), () => ({ tone: "success", text: `${who} ${names.length === 1 ? "is" : "are"} back on ${d.name}.` })),
  }));
}
