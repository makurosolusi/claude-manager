/** /api/policy contract (spec PLAN/08 §5). Shared by the server routes and the web client; pure types. */
import type { AuditFacets, AuditRow as DbAuditRow } from "../db/policy.repository.ts";
import type { SleepCounts } from "../db/policy.sleep.repository.ts";
import type { AuditDetail, LogDetail } from "../policy/audit.detail.ts";
import type { SettingsChange } from "../policy/policy.apply.ts";
import type { Capability, Decision, PolicyConfig, PolicyRow, Protect, SleepScope } from "../policy/policy.types.ts";

export type { AuditDetail, AuditFacets, Capability, LogDetail, Decision, PolicyConfig, PolicyRow, Protect, SettingsChange, SleepScope };

/** GET /api/policy. `etag` is the If-Match of every write. */
export interface PolicyResponse {
  /** The mode in effect. */
  protect: Protect;
  config: PolicyConfig | null;
  /** Effective rows: the owner's cells and the mode's rule. */
  rows: PolicyRow[];
  /** False when a write would 409 (source run without CLAUDE_MANAGER_DEV_POLICY=1). */
  can_apply: boolean;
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
  /** Who started it ("manager:<id>", "cli", "dashboard"); absent on sleeps from older builds. */
  by?: string;
  reason?: string;
  counts: SleepCounts & { managerDecisions: number };
  /** Session ids that wrote a report this sleep. */
  sessions: string[];
}

/** GET /api/policy/sleep: the live state the page's sleep control reads. `blocker` = why a sleep cannot work (managed settings), else null. */
export interface SleepState { sleep: SleepView | null; etag: string; blocker: string | null }

/** PUT /api/policy/sleep body; the project is the dashboard's git root. `until` is HH:MM, an ISO time or "off" (no end); `for` is a length like 8h or 3d. */
export interface SleepInput { until?: string; for?: string; maxContinues?: number; scope?: SleepScope; confirm: true }

/** GET /api/policy/sleep/report?since&session. `text` totals at most 256 KiB; `bytes` is the full report file size. */
export interface SleepReport { sessions: { id: string; text: string; bytes: number }[] }

/** Body of PUT /api/policy; a field left out keeps what is stored. */
export interface PolicyInput {
  protect?: Protect;
  overrides?: PolicyConfig["overrides"];
  testCommands?: string[];
}

/** Result of every write. */
export interface PolicyWriteResult { policy: PolicyResponse; changes: SettingsChange[]; etag: string }

/** One audit table row (no agent_id: the UI never shows it). `detail` null = not recorded (before v3.13.0, or `logDetail` off); paths masked in privacy mode. */
export type AuditRow = Omit<DbAuditRow, "agent_id" | "detail"> & { detail: AuditDetail | null };

/** GET /api/policy/audit?q&role&decision&tool&cap&project&since&page&size (size ≤ 100, default 50; role/decision/tool/cap/project repeatable). `logDetail` = what is being recorded now. */
export interface AuditResponse { items: AuditRow[]; total: number; page: number; size: number; facets: AuditFacets; logDetail: LogDetail }
