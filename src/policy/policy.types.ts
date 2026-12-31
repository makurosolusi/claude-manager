/** Protection data model (docs/policy.md). Pure types; no runtime code. */

/** What a tool call touches; one call may touch several. */
export type Capability = "read" | "edit" | "test" | "shell" | "web" | "agents" | "git" | "push" | "mcp" | "secrets" | "control" | "delete";
/** Cell value; `default` = no hook decision, Claude Code's own mode and rules decide. */
export type Decision = "allow" | "ask" | "deny" | "default";
/** off (default): nothing is asked or denied. ask: the owner is asked. manager: a worker's ask goes to its manager. */
export type Protect = "off" | "ask" | "manager";

/** `config.json` `policy` key; absent = never set up. */
export interface PolicyConfig {
  enabled: boolean;
  protect: Protect;
  scope: "user" | "project";
  /** scope=project only; absolute git root. */
  projectDir?: string;
  /** Row name (role | "main" | "unknown") → the cells the owner set. */
  overrides: Record<string, Partial<Record<Capability, Decision>>>;
  testCommands?: string[];
  /** Owner sleep mode; absent = awake. */
  sleep?: SleepConfig;
  /** The last sleep that ended, for the morning summary. */
  lastSleep?: SleepConfig & { endedAt: string; how: "off" | "auto" };
  /** What managers may grant their workers (protect "manager"); a missing field = DEFAULT_DELEGATION's value. */
  delegation?: Partial<DelegationConfig>;
  /** The permission presets: which one is active, and the owner's own. */
  presets?: PresetsConfig;
}

/** A Claude Code permission mode, as `permissions.defaultMode` spells it. */
export type PermissionMode = "auto" | "default" | "acceptEdits" | "plan" | "bypassPermissions" | "dontAsk";
/** What a preset sets: Claude Code's starting mode, and the cells set by hand. Protection is separate. */
export interface PresetDef { mode: PermissionMode; overrides: PolicyConfig["overrides"] }
/** `protect` is a legacy field of presets saved before protection became separate: kept in the file, never read. */
export interface CustomPreset extends PresetDef { id: string; name: string; notes?: string; protect?: Protect }
/**
 * The preset in effect; `mode` is what was written to settings, absent = nothing (Auto, Claude Code's own default, that nobody picked).
 * `told`: claude-manager set it, not the owner ("fresh" = at install, "moved" = an update); there until the owner has seen the notice.
 */
export interface ActivePreset { id: string; mode?: PermissionMode; told?: Told }
export type Told = "fresh" | "moved";
/** `policy.presets`. `undo` = the state before the last preset change. */
export interface PresetsConfig { active?: ActivePreset; custom: CustomPreset[]; undo?: PresetsUndo }
export interface PresetsUndo { active?: ActivePreset; custom: CustomPreset[]; overrides: PolicyConfig["overrides"] }

/** `policy.delegation`: the capabilities a manager may grant its workers, and the longest grant it may give. */
export interface DelegationConfig { caps: Capability[]; maxTtlMin: number }

/** One requested cell change; `before` is the cell value when the request was filed (stale check). */
export interface PolicyChange {
  row: string;
  capability: Capability;
  decision: Decision;
  before?: Decision;
}

export type PolicyRequestStatus = "pending" | "approved" | "denied" | "expired";

/** A policy change request in `policy-requests.json`; the host is its only writer. */
export interface PolicyRequest {
  id: string;
  createdAt: string;
  source: "manager" | "watcher";
  managerId?: string;
  changes: PolicyChange[];
  /** Filing reasons, newest last, at most REQUEST_REASONS_MAX. */
  reasons: string[];
  /** How many filings were coalesced into this request. */
  count: number;
  blocked?: { worker?: string; tool?: string };
  status: PolicyRequestStatus;
  answeredAt?: string;
  answer?: "approve" | "temporary" | "deny";
  message?: string;
  /** Set when answered "temporary": the allow ends at `until` (ISO); `from` = "row.cap" → the cell value it goes back to. */
  temporary?: { until: string; from: Record<string, Decision> };
}

/** One owner sleep window: ISO times, the absolute git root it covers, the Stop-hook continuation cap. */
export interface SleepConfig {
  since: string;
  until: string;
  projectDir: string;
  maxContinues: number;
  /** Who sleep applies to; absent = "all". */
  scope?: SleepScope;
  /** Who started it: "manager:<id>" for an agent, "cli" or "dashboard" for the owner; absent on sleeps from older builds (the owner's). */
  by?: string;
  /** Why it was started (required of a manager). */
  reason?: string;
  /** A project-scope policy moved to user scope for the night; undone on wake. Never copied to `lastSleep`. */
  restore?: { scope?: { projectDir: string } };
}

/** "managers": only host-started manager sessions (per-spawn settings) · "all": every Claude Code session on this machine. */
export type SleepScope = "managers" | "all";

/** Row → the cells the owner set; every known row is present, so a row without cells is told from an unknown agent. */
export type PolicyMatrix = Record<string, Partial<Record<Capability, Decision>>>;

/** One row as shown: `source` "override" = the owner set the cell, "preset" = the rule of the mode. */
export interface PolicyRow {
  row: string;
  kind: "main" | "preset" | "custom" | "unknown";
  cells: Record<Capability, { decision: Decision; source: "preset" | "override" }>;
}

/** `~/.claude-manager/policy.compiled.json`, the only file the hook reads. */
export interface PolicySnapshot {
  version: 3;
  /** claude-manager version that compiled it. */
  compiledBy: string;
  /** sha256 of the config the snapshot was compiled from. */
  configSha: string;
  protect: Protect;
  matrix: PolicyMatrix;
  testCommands: string[];
  /** What managers may delegate to workers (overlays). */
  delegate: DelegationConfig;
  /** Active owner sleep window; missing = awake. A missing `scope` reads as "all". */
  sleep?: { since: string; until: string; projectDir: string; maxContinues: number; scope?: SleepScope };
}

/** PreToolUse stdin fields the policy reads; everything else is ignored. All untrusted. */
export interface HookInput {
  tool_name?: unknown;
  tool_input?: unknown;
  agent_id?: unknown;
  agent_type?: unknown;
  cwd?: unknown;
  permission_mode?: unknown;
  session_id?: unknown;
  tool_use_id?: unknown;
  transcript_path?: unknown;
}

/** The only I/O `decide` may do. Each returns null for a missing path and throws on any other error. */
export interface PolicyFs {
  /** Canonical path with symlinks resolved; null when the path (or a link target) doesn't exist. */
  realpath(path: string): string | null;
  /** UTF-8 file content; null when missing. */
  readText(path: string): string | null;
  /** Names in a folder; null when it is missing or not a folder. Without it a folder counts as unreadable. */
  listDir?(path: string): string[] | null;
}

/** Process env values `decide` may consult; passed in so `decide` stays pure. */
export interface PolicyEnv {
  CLAUDE_PROJECT_DIR?: string;
  HOME?: string;
  /** Set by the host on its manager child to that child's session id; its own `mcp__cm__*` tools then never prompt. */
  CLAUDE_MANAGER_HOST_SESSION?: string;
  /** "1" on a manager the host started for a scheduled job run: an Ask for push is then a deny (`applyUnattended`). */
  CLAUDE_MANAGER_UNATTENDED?: string;
  /** "true" or "1" in CI: a raw full test run is then allowed (`fullSuiteDeny`). */
  CI?: string;
}

/** Told when the overlays or orders file can't be read; it then lifts nothing. */
export type OnUnreadable = (what: "overlays" | "orders", err: unknown) => void;

/** Outcome of `decide`; `rule` is a fixed audit id, `reason` never echoes the input. */
export interface PolicyResult {
  decision: Decision;
  row: string;
  cap: Capability | null;
  rule: string;
  reason: string;
  /** Nothing decided, but a push, recursive delete or secret access happened: recorded, never shown to the agent. */
  notice?: true;
}
