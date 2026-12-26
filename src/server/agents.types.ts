import type { Tier } from "../config/config.store.ts";

export type AgentKind = "preset" | "custom" | "external";
export type ExternalSource = "file" | "builtin" | "plugin" | "unknown";
export interface AgentScope { scope: "user" | "project"; path: string; state: "installed" | "edited" | "missing" | "shadowed" }
export interface AgentUsage { requests: number; cost_usd: number; unpriced: number; last_ts: string | null; rerouted_pct: number | null }
export interface AgentRow {
  name: string; kind: AgentKind; source: ExternalSource | null; status: "enabled" | "disabled";
  description: string | null; color: string | null;
  /** Claude Code `effort` frontmatter value; null = inherits the session level (and for externals). */
  effort?: string | null;
  /** Chosen dashboard face, `bot:<id>:<colour>`; absent = the role's own bot. */
  icon?: string;
  /** Skill folders a custom agent preloads (its `skills` front matter); absent = none. */
  skills?: string[];
  tier: Tier | null;            // null for externals
  pin: string | null;           // config.roleModels value when it's a model, else null
  alias: string | null;         // opus|sonnet|haiku, or the pin, or the external file's model
  model_id: string | null;      // config.tiers[tier] when tier-routed; the pin when it's a full ID
  tools: string[] | null;       // null = inherit all
  disallowed_tools: string[] | null;
  scopes: AgentScope[]; main_agent: boolean; usage: AgentUsage;
  /** Fields that differ from the role's default (owner overrides, plus `model` for a preset routed off its tier); [] for externals. */
  customized: ResetField[];
  /** Plugin or repository an external file belongs to and where the file is; absent when there is no file. */
  origin?: { plugin?: string; project?: string; path: string };
  /** True when the user's Claude Code settings block this agent (`permissions.deny: ["Agent(name)"]`). */
  denied?: boolean;
  /** Provenance of a hired agent (a copy of a plugin, file or market agent); absent for presets, hand-made roles and externals. */
  hired_from?: { source: "plugin" | "file" | "market"; ref: string; version?: string; sha256?: string; hired_at: string };
  /** Hired from a plugin or file whose upstream text changed since the hire (or the last "keep mine"). */
  upstream_changed?: boolean;
  /** Hired from a plugin or file that no longer exists; the copy keeps working. */
  upstream_gone?: boolean;
  /** True when a prompt override was written against an older default prompt than the current one. */
  default_changed: boolean;
}
/** One session that used one agent: its runs there and the latest request. */
export interface AgentUseRow { agent: string; session_id: string; title: string | null; project_cwd: string | null; main_agent: string | null; runs: number; last_ts: string }
/** GET /api/agent-use answer. */
export interface AgentUseResponse { items: AgentUseRow[]; truncated: boolean }
/** A managed role's values before owner overrides: what a reset returns to. */
export interface AgentDefaults { description: string; tools: string[] | null; disallowed_tools: string[] | null; color: string | null; effort?: string | null; prompt: string; tier: Tier }
export interface AgentsResponse { items: AgentRow[]; truncated: boolean; etag: string; tiers: Record<Tier, string>; known_tools: string[]; warnings: string[]; installed: boolean }
export interface AgentDetail extends AgentRow { prompt: string | null; prompt_source: "config" | "file" | "default" | null; file_path: string | null; warnings: string[]; etag: string; defaults: AgentDefaults | null; /** The critic only. */ record?: CriticTrack }
/** `points` = findings raised; `passed` includes "pass with points". */
export interface CriticCounts { looks: number; sentBack: number; passed: number; points: number; falseAlarms: number; misses: number; tokens: number }
export interface CriticLesson { id: string; text: string; source: "miss" | "false-alarm" | "owner" | "learned"; at: string }
/** The critic's track record: all time, the last 30 days, the first line's time and its active lessons. */
export interface CriticTrack extends CriticCounts { recent: CriticCounts; since: string | null; lessons: CriticLesson[] }
export type ModelChoice = { tier: Tier } | { pin: string } | { default: true }; // default: presets only
export interface AgentInput { name: string; description: string; model: { tier: Tier } | { pin: string }; tools: string[] | null; prompt?: string; icon?: string;
  /** Skill folder names the agent preloads (custom agents only); null or [] = none. */
  skills?: string[] | null }
/** Field names a PATCH `reset` list (and `customized`) uses. */
export type ResetField = "description" | "tools" | "disallowed_tools" | "color" | "prompt" | "effort" | "icon" | "model";
export type AgentPatch = Partial<Omit<AgentInput, "name" | "model">> & {
  model?: ModelChoice; enabled?: boolean; disallowed_tools?: string[] | null; color?: string; effort?: string; icon?: string;
  /** `true` = keep the prompt override as it is against the current default ("Keep mine"); clears `default_changed`. */
  based_on?: true;
  /** Back to the default first: true = every field, or a list. */
  reset?: true | ResetField[];
};
export interface AgentWriteResult { agent: AgentDetail; applied: number /* installs re-applied */; etag: string }
/** A dashboard address change waiting for the new page to confirm it, and one that went back to the old values. */
export interface SessionBind { host: string; port: number }
export interface SessionInfo {
  write: boolean; token: string | null; local?: boolean; tunnel?: boolean;
  pendingBind?: { nonce: string; next: SessionBind; deadline: number } | null;
  bindReverted?: { previous: SessionBind; attempted: SessionBind; reason: string } | null;
}
