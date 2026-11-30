/** Permission policy data model (spec PLAN/08 §2). Pure types; no runtime code. */

/** What a tool call touches, as the policy sees it (§2.1); one call may touch several (v2.0.0). */
export type Capability = "read" | "edit" | "test" | "shell" | "web" | "agents" | "git" | "push" | "mcp" | "secrets" | "control" | "delete";
/** Cell value; `default` = no hook decision, Claude Code's own mode and rules decide. */
export type Decision = "allow" | "ask" | "deny" | "default";
export type PresetName = "strict" | "balanced" | "autonomous";

/** `config.json` `policy` key (§2.2); absent = never set up. */
export interface PolicyConfig {
  enabled: boolean;
  preset: PresetName;
  scope: "user" | "project";
  /** scope=project only; absolute git root. */
  projectDir?: string;
  /** Row name (role | "main" | "unknown") → capability overrides. */
  overrides: Record<string, Partial<Record<Capability, Decision>>>;
  defaultMode?: "acceptEdits" | null;
  testCommands?: string[];
  /** A worker's Ask goes to its manager (a deny saying "ask your manager"), never the owner (v2.0.0 owner switch); absent = true. */
  workersAskManager?: boolean;
  /** A main session started as a known role (`claude --agent manager`) reads that role's row (v2.0.0 owner switch); absent = true. */
  mainUsesAgentRow?: boolean;
  /** The Stop hook pushes back once when a manager asks the owner for a cap the matrix allows (v2.3.0 owner switch); absent = true. */
  handbackGuard?: boolean;
  /** Worker `ask` outcomes become `deny` with "report to the manager" (v0.4.1); absent = false. */
  escalate?: boolean;
  /** Owner sleep mode (v0.5.0); absent = awake. */
  sleep?: SleepConfig;
  /** The last sleep that ended, for the morning summary. */
  lastSleep?: SleepConfig & { endedAt: string; how: "off" | "auto" };
  /** Auto-reverting cells ("Allow for 24 h", v0.6.0 §8); absent = none. */
  temporary?: TemporaryCell[];
  /** What managers may grant their workers (v0.7.0); absent or a missing field = DEFAULT_DELEGATION's value. */
  delegation?: Partial<DelegationConfig>;
  /** Row → globs that count as in-project for read/edit (policy.extrapaths.ts); absent row = its default. */
  extraPaths?: Record<string, string[]>;
}

/** `policy.delegation`: the capabilities a manager may grant its workers, and the longest grant it may give. */
export interface DelegationConfig {
  /** Legacy (v0.7.0); v2.0.0 delegates whatever `caps` lists. */
  enabled?: boolean;
  /** Never `push`: owner-only actions are grantable only in bypassPermissions mode, implicitly (policy.grants.ts). */
  caps: Capability[];
  maxTtlMin: number;
  /** Manager (session) id → its caps; narrows `caps` (intersection), never widens it. */
  managers?: Record<string, Capability[]>;
}

/** One manager grant in `host/grants/<managerId>.json` (host-written). `until`/`at` are ISO times. */
export interface Grant {
  id: string;
  agentType: string;
  agentId?: string;
  caps: Capability[];
  until: string;
  reason: string;
  by: string;
  at: string;
}

/** The snapshot's delegation scope, compiled from `policy.delegation`. */
export interface DelegateScope {
  enabled: boolean;
  caps: Capability[];
  managers?: Record<string, Capability[]>;
  /** `policy.delegation.maxTtlMin`: the hook ignores a grant longer than this; missing = GRANT_TTL_MAX_MIN. */
  maxTtlMin?: number;
}

/** One temporary cell: `decision` holds until `until` (ISO), then the cell goes back to `from` (its decision before). */
export interface TemporaryCell {
  row: string;
  cap: Capability;
  decision: Decision;
  from: Decision;
  until: string;
}

/** One requested cell change (v0.6.0 §8); `before` is the cell value when the request was filed (stale check). */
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

/** One owner sleep window (v0.5.0): ISO times, the absolute git root it covers, the Stop-hook continuation cap. */
export interface SleepConfig {
  since: string;
  until: string;
  projectDir: string;
  maxContinues: number;
  /** Who sleep applies to; absent = "all" (a sleep stored before v2.0.0 wrote denyInsteadOfPrompting machine-wide). */
  scope?: SleepScope;
  /** What `sleep on --fix` changed, undone on wake (policy.sleep.fix.ts). Never copied to `lastSleep`. */
  restore?: SleepRestore;
}

/** "managers": only host-started manager sessions (per-spawn settings) · "all": every Claude Code session on this machine. */
export type SleepScope = "managers" | "all";

/** Owner settings `sleep on --fix` changed: off before (`enabled: false`), escalate before (`null` = unset), project scope before. */
export interface SleepRestore { enabled?: false; escalate?: false | null; scope?: { projectDir: string } }

export type PolicyMatrix = Record<string, Record<Capability, Decision>>;

/** One row of the effective matrix, with where each cell came from (§5 `PolicyRow`). */
export interface PolicyRow {
  row: string;
  kind: "main" | "preset" | "custom" | "unknown";
  cells: Record<Capability, { decision: Decision; source: "preset" | "override" }>;
  /** Globs outside the project this row may read/edit; absent = none. */
  /** `hidden`: how many globs the API withheld (privacy mode); `globs` is then empty. */
  extraPaths?: { globs: string[]; source: "override"; hidden?: number };
}

/** One compiled `extraPaths` glob: `re` matches a canonical absolute path or its `~/…` form. */
export interface ExtraPath { glob: string; re: string }

/** `~/.claude-manager/policy.compiled.json`, the only file the hook reads (§2.6). v2.0.0: the matrix is the whole policy. */
export interface PolicySnapshot {
  version: 2;
  /** claude-manager version that compiled it. */
  compiledBy: string;
  /** sha256 of the config the snapshot was compiled from. */
  configSha: string;
  matrix: PolicyMatrix;
  testCommands: string[];
  projectDir?: string;
  /** What managers may delegate to workers (overlays). */
  delegate: { caps: Capability[]; maxTtlMin: number };
  /** `policy.mainUsesAgentRow`; missing = true. */
  mainUsesAgentRow?: boolean;
  /** `policy.workersAskManager`; missing = true. */
  workersAskManager?: boolean;
  /** `policy.handbackGuard`; missing = true. */
  handbackGuard?: boolean;
  /** Row → precompiled `extraPaths`; missing = none. */
  extraPaths?: Record<string, ExtraPath[]>;
  /** Active owner sleep window; missing = awake. A missing `scope` reads as "all". */
  sleep?: { since: string; until: string; projectDir: string; maxContinues: number; scope?: SleepScope };
}

/** PreToolUse stdin fields the policy reads (§3); everything else is ignored. All untrusted. */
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
  /** The session's scratchpad directory (Claude Code v2.1.257+); trusted only in the expected shape (policy.scratch.ts). */
  scratchpad_dir?: unknown;
}

/** The only I/O `decide` may do. Each returns null for a missing path and throws on any other error. */
export interface PolicyFs {
  /** Canonical path with symlinks resolved; null when the path (or a link target) doesn't exist. */
  realpath(path: string): string | null;
  /** True when something (including a dangling symlink) exists at the path itself. */
  lexists(path: string): boolean;
  /** UTF-8 file content; null when missing. */
  readText(path: string): string | null;
  /** Entry names in a directory; null when it doesn't exist. */
  listDir(path: string): string[] | null;
  /** What the path itself is (a symlink is not followed) and its size; null when missing. */
  info(path: string): { kind: "file" | "dir" | "link" | "other"; size: number } | null;
}

/** Process env values `decide` may consult; passed in so `decide` stays pure. */
export interface PolicyEnv {
  CLAUDE_PROJECT_DIR?: string;
  HOME?: string;
  /** Claude Code's config dir override; the steward's `~/.claude` paths and user-scope agent file follow it. */
  CLAUDE_CONFIG_DIR?: string;
  /** Claude Code's temp root override; the scratchpad lives under it when set. */
  CLAUDE_CODE_TMPDIR?: string;
  /** Set by the host on its manager child to that child's session id; gates the main row's `mcp__cm__*` tools. */
  CLAUDE_MANAGER_HOST_SESSION?: string;
  /** Set by the installed hook for a config dir `install` never recorded (policy.hook.env.ts): `extraPaths` are off. */
  CLAUDE_MANAGER_CONFIG_UNTRUSTED?: string;
}

/** Told when the overlays or orders file can't be read; it then lifts nothing. */
export type OnUnreadable = (what: "overlays" | "orders", err: unknown) => void;

/** Outcome of `decide`; `rule` is a fixed audit id (§2.7), `reason` never echoes the input. */
export interface PolicyResult {
  decision: Decision;
  row: string;
  cap: Capability | null;
  rule: string;
  reason: string;
}
