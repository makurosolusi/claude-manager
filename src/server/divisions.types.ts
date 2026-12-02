/** Wire types of /api/divisions. */

export interface DivisionView {
  id: string;
  name: string;
  purpose: string;
  /** Pool role whose prompt is the base of this division's manager. */
  manager: string;
  /** Agent file the division's manager runs as: `manager` for Default, else `<id>-manager`. */
  agent: string;
  /** The implicit Default division: roster follows the pool, cannot be edited or deleted. */
  implicit: boolean;
  /** Enabled agents for Default; the stored roster otherwise (a disabled role keeps its place but does not run). */
  roster: string[];
  rules: string;
  /** Owner-approved written scope for red-team work; "" when none. */
  scope: string;
  /** Roster name -> team label chip ("red", "blue"...). */
  labels: Record<string, string>;
  template: string | null;
  icon: string | null;
  color: string | null;
  /** Market pack the division came from; null when hand-made (optional so existing view fixtures still type-check). */
  pack?: { ref: string; version: string } | null;
  /** Roster has a red-labelled agent but no scope: the manager gives that agent no work. */
  scope_missing: boolean;
  /** Roster past the warning limit. */
  warning: string | null;
  /** Project paths whose managers start in this division. */
  projects: string[];
}

export interface PoolAgent {
  name: string;
  kind: "preset" | "custom" | "builtin";
  disabled: boolean;
  description: string;
  /** Tier the agent runs at (think/work/basic); null for Claude Code built-ins. */
  tier: string | null;
  /** Model the owner pinned (alias or id); null when the tier decides. */
  model: string | null;
}

export interface TemplateView {
  id: string;
  name: string;
  purpose: string;
  roster: string[];
  /** Agents the template wants that are not in the pool yet ("hire to fill"). */
  slots: string[];
  labels: Record<string, string>;
}

export interface DivisionsResponse {
  items: DivisionView[];
  pool: PoolAgent[];
  templates: TemplateView[];
  limits: { warn: number; max: number };
  etag: string;
  /** Set on a create: template agents that are not in the pool, never created silently. */
  missing?: string[];
  /** Set on a write that pushed a roster past the warning limit. */
  warning?: string;
}

/** Body of POST /api/divisions. */
export interface DivisionCreateBody {
  id: string;
  template?: string;
  name?: string;
  purpose?: string;
  /** Replaces the template's roster when given. */
  roster?: string[];
  scope?: string;
  icon?: string;
  color?: string;
  /** Base manager role and extra rules; set when duplicating a division. */
  manager?: string;
  rules?: string;
}
