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
