import { DEFAULT_DIVISION } from "./division.choice.ts";
import { isAgentKey, type AgentKey } from "./workspace.model.ts";

// Who answers a new Workspace chat. Every place that shows or starts the next chat reads it from here, so the heading,
// the composer chip and the start request can never disagree, and plain Claude is never reached by a fallback.

/** A project's teams as GET /api/managers/divisions?cwd= gives them; `unverified` when that read failed (saved teams are trusted). */
export interface TeamChoices { divisions: readonly { id: string }[]; projectDefault?: string; unverified?: true }

/**
 * The agent of the next new chat, in order: the link's `agent`; the owner's explicit pick saved for this project; the project's
 * default team; else Manager. Plain Claude only when the link or the saved pick says so. A saved or default team that no longer
 * exists is skipped. null while that cannot be told yet (the project's teams are still loading): show loading, never a guess.
 */
export function resolveAgent(o: { param?: string | null; saved?: AgentKey; choices?: TeamChoices }): AgentKey | null {
  if (isAgentKey(o.param)) return o.param;
  const c = o.choices;
  if (!c) return o.saved && !o.saved.startsWith("division:") ? o.saved : null;
  const exists = (k: AgentKey) => !k.startsWith("division:") || !!c.unverified || c.divisions.some((d) => `division:${d.id}` === k);
  if (o.saved && exists(o.saved)) return o.saved;
  const def = c.projectDefault && c.projectDefault !== DEFAULT_DIVISION ? `division:${c.projectDefault}` : undefined;
  return isAgentKey(def) && exists(def) ? def : "manager";
}

/** What the new-chat hook holds: the project's teams and an on-screen pick, each kept with the project it belongs to. */
export interface NewChatState { choices?: { root: string | undefined; value: TeamChoices }; picked?: { root: string; key: AgentKey } }

/**
 * The next new chat's agent from the hook's state: an on-screen pick for this project beats the link (it was made after the link
 * was opened); otherwise the saved pick. Choices read for another project are ignored, so a switch never borrows its teams.
 */
export function newChatAgent(rootId: string | undefined, param: string | null, s: NewChatState, saved: (rootId: string) => AgentKey | undefined): AgentKey | null {
  if (!rootId) return null;
  const own = s.picked && s.picked.root === rootId ? s.picked.key : undefined;
  const choices = s.choices && s.choices.root === rootId ? s.choices.value : undefined;
  return resolveAgent({ param: own ? null : param, saved: own ?? saved(rootId), choices });
}

/** localStorage flag: saved agents written by the old page have been cleaned once. */
export const AGENTS_MIGRATED_KEY = "cm-workspace-agent-migrated";
const SAVED_PREFIX = "cm-workspace-agent:";
type Store = Pick<Storage, "length" | "key" | "getItem" | "setItem" | "removeItem">;

/**
 * One-time cleanup: the old page saved every `?agent=` link (the Projects page always sent `manager`) as if it were a pick, so a
 * saved "manager" was rarely chosen and would hide the project's default team. They are cleared once; real picks are made again.
 */
export function migrateSavedAgents(store?: Store): void {
  try {
    const s = store ?? localStorage;
    if (s.getItem(AGENTS_MIGRATED_KEY)) return;
    const keys = Array.from({ length: s.length }, (_, i) => s.key(i)).filter((k): k is string => !!k && k.startsWith(SAVED_PREFIX));
    for (const k of keys) if (s.getItem(k) === "manager") s.removeItem(k);
    s.setItem(AGENTS_MIGRATED_KEY, "1");
  } catch (e) {
    console.warn(`saved agents not cleaned (they still apply): ${e instanceof Error ? e.message : String(e)}`);
  }
}
