/** /api/policy contract (spec PLAN/08 §5). Shared by the server routes and the web client; pure types. */
import type { AuditFacets, AuditRow as DbAuditRow, AuditSummaryRow } from "../db/policy.repository.ts";
import type { SleepCounts } from "../db/policy.sleep.repository.ts";
import type { SettingsChange } from "../policy/policy.apply.ts";
import type { Capability, Decision, PolicyConfig, PolicyRow, PresetName, SleepScope } from "../policy/policy.types.ts";

export type { AuditFacets, AuditSummaryRow, Capability, Decision, PolicyConfig, PolicyRow, PresetName, SettingsChange, SleepScope };

/** not_set_up: no `policy` in config.json · disabled: stored but off · drift: on but not enforced · blocked: managed settings win. */
export type PolicyStatus = "not_set_up" | "enforced" | "disabled" | "drift" | "blocked";

/** Stored policy as the API reports it. */
export type PolicyConfigView = PolicyConfig;

/** GET /api/policy. `etag` is the If-Match for PATCH/DELETE; PUT takes the etag from its preview. */
export interface PolicyResponse {
  status: PolicyStatus;
  /** Why status is drift or blocked (first one is the banner text); empty otherwise. */
  reasons: string[];
  config: PolicyConfigView | null;
  /** Privacy mode: `config.extraPaths` is left out and each row's `extraPaths` carries a count only. */
  globs_hidden?: true;
  /** Effective matrix; the Balanced preview when not set up. */
  rows: PolicyRow[];
  /** Settings file holding the applied policy; null when nothing is applied. */
  settings_path: string | null;
  /** Registered hook as one string (`<command> <args…>`); null when nothing is applied. */
  hook_command: string | null;
  /** "source" = the dashboard runs under bun from the checkout. */
  hook_source: "binary" | "source";
  /** False when apply/preview would 409 (source run without CLAUDE_MANAGER_DEV_POLICY=1); turning the policy off still works. */
  can_apply: boolean;
  installed_scopes: ("user" | "project")[];
  warnings: string[];
  /** Decision counts per role over the last 30 days (not in §5; feeds the banner and agent surfaces). */
  audit_summary: AuditSummaryRow[];
  /** The current sleep, or the last one when it ended under 24 h ago; null otherwise. */
  sleep: SleepView | null;
  /** Active owner orders typed in chat (v1.0.0), soonest expiry first; absent from older dashboards. */
  orders?: { session: string; caps: string[]; at: string }[];
  etag: string;
}

/** Owner sleep mode as the API reports it (spec PLAN/09 §5). Counts are as of the last sync. */
export interface SleepView {
  /** asleep: before `until` · expired: past `until`, not finalized yet · ended: moved to `lastSleep`. */
  state: "asleep" | "expired" | "ended";
  since: string;
  until: string;
  endedAt?: string;
  projectDir: string;
  maxContinues: number;
  counts: SleepCounts & { managerDecisions: number };
  /** Session ids that wrote a report this sleep. */
  sessions: string[];
}

/** PUT /api/policy/sleep body; the project is the dashboard's git root. */
export interface SleepInput { until?: string; maxContinues?: number; scope?: SleepScope; confirm: true }

/** GET /api/policy/sleep/report?since&session. `text` totals at most 256 KiB; `bytes` is the full report file size. */
export interface SleepReport { sessions: { id: string; text: string; bytes: number }[] }

/** Body of POST /api/policy/preview and PUT /api/policy (PUT adds `confirm: true`). Project scope uses the dashboard's git root. */
export interface PolicyInput {
  preset: PresetName;
  scope: "user" | "project";
  overrides?: PolicyConfig["overrides"];
  defaultMode?: "acceptEdits" | null;
  testCommands?: string[];
  /** A worker's Ask goes to its manager; left out keeps the stored value (on by default). */
  workersAskManager?: boolean;
  /** Main session started as a role reads that role's row; left out keeps the stored value (on by default). */
  mainUsesAgentRow?: boolean;
  /** The Stop hook pushes back once when a manager asks for a cap it is allowed; left out keeps the stored value (on by default). */
  handbackGuard?: boolean;
}

/** One GET /api/policy/conflicts item: a CLAUDE.md rule line that disagrees with the manager's matrix row. */
export type { Conflict as PolicyConflict } from "../policy/policy.conflicts.ts";

export type PolicyPutInput = PolicyInput & { confirm: true };

/** PATCH /api/policy/rows/:row body: cells, and/or `extraPaths` (globs; [] = none, null = the default, also none; "previous" = what the `extraPaths` PATCH that returned this If-Match replaced, so a privacy view can undo). */
export type PolicyRowPatch = Partial<Record<Capability, Decision>> & { extraPaths?: string[] | null | "previous" };

/** POST /api/policy/preview; writes nothing. `etag` is the If-Match for the PUT. */
export interface PolicyPreview { changes: SettingsChange[]; settings_path: string; rows: PolicyRow[]; etag: string }

/** PUT, PATCH and DELETE result. */
export interface PolicyWriteResult { policy: PolicyResponse; changes: SettingsChange[]; etag: string }

/** One audit table row (no agent_id: the UI never shows it). */
export type AuditRow = Omit<DbAuditRow, "agent_id">;

/** GET /api/policy/audit?q&role&decision&tool&cap&since&page&size (size ≤ 100, default 50; role/decision/tool/cap repeatable). */
export interface AuditResponse { items: AuditRow[]; total: number; page: number; size: number; facets: AuditFacets }
