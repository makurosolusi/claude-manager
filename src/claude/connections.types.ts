// Shared shapes for the owner's Claude connection list (several tokens with failover). Pure types only: the host, the
// server, the CLI and the web page all import this file, so no runtime imports here. No view ever carries a token value.

/** "token" = a proxy or API token sent as ANTHROPIC_AUTH_TOKEN to `baseUrl`; "login" = the Claude account login. */
export type ConnKind = "token" | "login";
/** Auto: the first healthy entry from the top. Manual: `preferred` first, then the rest in order (failover still applies). */
export type ConnMode = "auto" | "manual";
/** Who wrote the list file last. */
export type ConnListSource = "ui" | "restore" | "migrated";

/** Wire format a token connection speaks; absent = "anthropic" (today's behaviour). */
export type ConnApi = "anthropic" | "openai";
/** Upstream model name per Claude tier. */
export type TierModels = Partial<Record<"opus" | "sonnet" | "haiku", string>>;
/** What probing a base URL found (no tokens spent): the API type, its model ids and a suggested tier map. */
export interface DetectResult { api: ConnApi | null; baseUrl: string; models: string[]; suggested: TierModels; message: string }

/** One saved connection in `<appDir>/claude-connection.json` (v2). `token` only for kind "token"; never leaves the server. */
export interface ConnEntry {
  id: string;
  name: string;
  kind: ConnKind;
  baseUrl?: string;
  token?: string;
  /** Optional owner-entered expiry, "YYYY-MM-DD"; only warns (from EXPIRY_WARN_DAYS before), never marks the entry dead. */
  expiresOn?: string;
  /** Only for kind "token". Absent = "anthropic". */
  api?: ConnApi;
  /** Only for kind "token". Absent = pick defaults. */
  models?: TierModels;
  /** ISO time the token (or the entry) was last set. */
  tokenSetAt: string;
  /** The owner paused it: never picked automatically until resumed. Absent when not paused, never `false`. */
  paused?: true;
}

/** The whole list file, version 2. Order of `entries` is the failover order. */
export interface ConnList {
  version: 2;
  mode: ConnMode;
  preferred?: string;
  setAt: string;
  source: ConnListSource;
  entries: ConnEntry[];
}

/** Version 1 file (single connection), read only for migration. */
export interface ConnListV1 { mode: "account" | "custom"; baseUrl?: string; token?: string }

/**
 * Masked token identity "…abcd·1a2b3c4d": the last 4 characters (only when the token has at least 12) plus the first
 * 8 hex digits of its sha256; "·1a2b3c4d" alone for a short token. Computed on the server only.
 */
export type Fingerprint = string;

export type ConnStatus = "ok" | "exhausted" | "dead";
/**
 * rejected = 401/403 or authentication/permission error; billing = billing_error; rate_limit = 429 / usage limit;
 * server = 5xx/overloaded that persisted through retries on the same connection more than once (exhausted, with backoff).
 */
export type ConnReason = "rejected" | "billing" | "rate_limit" | "server";

/** Health of one entry, as last marked by the host from a real error. Applies only while `fp` equals the current token's. */
export interface ConnHealth {
  fp: Fingerprint;
  status: ConnStatus;
  /** ISO time an "exhausted" entry may be tried again. */
  until?: string;
  reason?: ConnReason;
  /** The mark comes from a quota reading: only the owner's own check, or `until`, ends it. */
  quota?: true;
  /** The route of a quota mark: the same token on another base URL is another quota. */
  route?: string;
  /** Consecutive rate-limit marks without a reset time; picks the backoff step. */
  strikes: number;
  at: string;
}

/** The class of a real call's failure; never remote text. */
export type ConnErrorClass = "auth" | "billing" | "rate_limit" | "server" | "network" | "timeout" | "not_found" | "unknown";

/** The latest real call results on one token (by fingerprint); a new token starts a fresh record. */
export interface ConnResult {
  fp: Fingerprint;
  lastOk?: string;
  lastError?: { class: ConnErrorClass; at: string };
  /** When this token was first rejected (401/403): shown as "expired at". */
  first401At?: string;
}

/**
 * `<appDir>/claude-connection.state.json`; written by the host only. `current` is the sticky connection: new spawns use it
 * while it is usable, so a session never flaps back to the top entry on its own.
 */
export interface ConnStateFile { version: 1; current?: string; entries: Record<string, ConnHealth>; results?: Record<string, ConnResult>; quotas?: Record<string, ConnQuotaRecord>; /** By route. */ central?: Record<string, ConnCentralRecord> }

/** The share of a quota the owner was warned at. */
export type ConnWarnLevel = 80 | 95;
/** The kept quota of one entry's token: the latest numbers, the recent readings (for the forecast) and the warning sent. */
export type ConnQuotaRecord = ConnQuota & { fp: Fingerprint; route?: string; readings?: ConnQuotaReading[]; warned?: ConnWarnLevel };
export interface ConnQuotaReading { at: number; used: number }
/** A token's own quota, in tokens. */
export interface ConnUsage { used: number; limit: number }
/** The central Claude account behind a proxy: one limit window, `pct` 0-100. */
export type ConnWindowKey = "fiveHour" | "sevenDay";
export interface ConnWindowReading { pct: number; resetsAt: string | null }
export type ConnCentralReading = Record<ConnWindowKey, ConnWindowReading | null>;
/** The kept central-account windows of one route, each with when it was read and the warning sent. */
export type ConnCentralRecord = Partial<Record<ConnWindowKey, ConnWindowReading & { at: string; warned?: ConnWarnLevel }>>;
/** What a proxy's usage answer says (connection.quota.ts); null and a null window are "unknown now". */
export interface ConnProxyUsage { quota: ConnUsage | "unlimited" | null; central: ConnCentralReading }

/** The latest quota numbers a refusal carried, per connection; `resetsAt` null when it gave none. */
export interface ConnQuota { used: number; inFlight: number; limit: number; resetsAt: string | null; at: string }

/** The health an entry has now: stored health whose fp matches the token and whose `until` has not passed, else ok. */
export interface ConnHealthNow { status: ConnStatus; until: string | null; reason: ConnReason | null; quota?: true }

/** A real failure the host saw on a child using an entry. */
export type ConnFailure =
  | { kind: "rejected" | "billing" | "server" }
  | { kind: "rate_limit"; resetsAt?: string; retryDelayMs?: number; quota?: true };

/** Where a running child's connection came from; settings:<scope> = a settings.json env override (failover cannot work). */
export type ConnSource = "list" | "env" | "settings:user" | "settings:project" | "settings:local" | "login";

/** What a manager record stores about the connection it was spawned with (ManagerRecord.conn). */
export interface ConnStamp { id: string | null; name: string | null; fp: Fingerprint | null; source: ConnSource; api?: ConnApi; /** The child's env points at the local gateway (OpenAI type, or a model map). */ routed?: boolean; /** The gateway base URL the child was spawned with (routed only): a new host process has another port. */ gw?: string; at: string }

/** Result of picking an entry for a spawn. `failedOver` = the preferred (manual) or top entry was skipped as unhealthy. */
export interface ConnPick {
  entry: ConnEntry | null;
  failedOver: boolean;
  /** No usable entry: the earliest `until` among exhausted entries (ISO), or null when all are dead. */
  waitUntil: string | null;
  /** Every entry is exhausted or dead. */
  allUnusable: boolean;
}

/** An entry whose expiry date is near or past. */
export interface ExpiryWarning { id: string; name: string; expiresOn: string; daysLeft: number }

/** Which sessions use an entry; filled by the host (the server alone answers with an empty one). */
export interface ConnUsedBy {
  /** The host's next spawn would use this entry. */
  host: boolean;
  managers: { id: string; name: string }[];
  workers: { id: string; name: string; managerId: string }[];
}

/** One entry as the API and CLI show it. Never a token value. */
export interface ConnEntryView {
  id: string;
  name: string;
  kind: ConnKind;
  baseUrl: string | null;
  fingerprint: Fingerprint | null;
  tokenSetAt: string;
  expiresOn: string | null;
  api: ConnApi;
  models: TierModels | null;
  /** Whole days until `expiresOn` (negative once past); null without a date. */
  expiresInDays: number | null;
  health: ConnHealthNow;
  paused?: true;
  /** Honest status: true only when the latest real call on this token succeeded; null = no call recorded yet. */
  connected: boolean | null;
  lastOk: string | null;
  lastError: { class: ConnErrorClass; at: string } | null;
  /** First 401/403 on this token, if any. */
  expiredAt: string | null;
  usedBy: ConnUsedBy;
  /** From the proxy's usage answer while a chat runs on it (host/connection.quota.watch.ts); "unknown" without one. */
  quota: "unknown" | { usedPct: number; left: number; limit: number; at: string };
  /** Percent used of the central Claude account's limits on this route; absent without a current reading. */
  central?: { fiveHour?: number; sevenDay?: number };
  /** An earlier entry with the same token (compared by full hash) or the same login, or null: offer Merge or Replace. */
  duplicateOf: { id: string; name: string } | null;
}

/** A Claude settings file that sets a connection variable under `env`; names only, never values. */
export interface SettingsEnvFinding { scope: "user" | "project" | "local"; path: string; names: string[] }

/** GET /api/claude/connections. */
export interface ConnectionsView {
  mode: ConnMode;
  preferred: string | null;
  /** null while the file has never been saved (empty list, or a v1 file not yet migrated on disk). */
  setAt: string | null;
  source: ConnListSource | null;
  entries: ConnEntryView[];
  /** False when the host could not be asked who uses what (host down): every `usedBy` is then empty, not "nobody". */
  usedByKnown: boolean;
  /** The id the next spawn would use, or null (no entries, or none usable). */
  active: string | null;
  allUnusable: boolean;
  expiry: ExpiryWarning[];
  /** The If-Match value for PUT/restore/test. */
  etag: string;
  /** ANTHROPIC_API_KEY is set in the host's environment. */
  envApiKey: boolean;
  /** Settings env overrides found (user, and project/local for `cwd` when given). */
  settingsEnv: SettingsEnvFinding[];
}

/** How the proxy answered when it was last asked how much is used: "late" = not just now, the kept numbers stand; "untold" = it never counts for this entry. */
export type ConnTold = "quota" | "unlimited" | "untold" | "paused" | "late";

/** GET /api/claude/connections/meter?chat=<manager id>: the connection that chat runs on, asked just now. Never a token value. */
export interface ConnMeter {
  /** Null: no list entry (an empty list, or a settings file sets the connection). */
  entry: ConnEntryView | null;
  /** The chat runs on it now; false: it is the one the next chat starts on. */
  inUse: boolean;
  told: ConnTold;
  /**
   * In tokens. `perHour`: the speed of the last hour, null while too few readings tell it, 0 when nothing was used.
   * `emptyAt`: when that speed uses up the rest, however far off; null without a speed above 0 or with nothing left.
   */
  quota: { used: number; limit: number; left: number; usedPct: number; at: string; perHour: number | null; emptyAt: string | null } | null;
  /** The central Claude account behind the proxy; a window not read, or reset since, is absent. */
  central: Partial<Record<ConnWindowKey, { pct: number; resetsAt: string | null; at: string }>>;
}

/** One entry in PUT: `id` keeps an existing entry; `token` undefined = keep the saved token, a string = replace it. */
export interface ConnEntryInput { id?: unknown; name?: unknown; kind?: unknown; baseUrl?: unknown; token?: unknown; expiresOn?: unknown; api?: unknown; models?: unknown; paused?: unknown }
/** PUT /api/claude/connections body: the whole list in order. */
export interface ConnectionsInput { mode?: unknown; preferred?: unknown; entries?: unknown }

/** One backup in GET /api/claude/connections/backups. */
export interface ConnBackupView { id: string; at: string; names: string[]; fingerprints: (Fingerprint | null)[] }

/** POST /api/claude/connections/test answer (and `connection test`). */
export interface ConnTestResult { ok: boolean; message: string; fp: Fingerprint | null; latencyMs: number; errorClass: ConnErrorClass | null }

/** Why a failover event happened: the HTTP class of the real error, an expiry date, a refusal of the request itself ("too long" that is not), or the owner's pick. */
export type ConnSwitchCause = "401" | "403" | "billing" | "429" | "5xx" | "timeout" | "expiry" | "owner" | "refused";
/** What a failover history line records. */
export type ConnSwitchKind = "switch" | "dead" | "all-exhausted" | "back-to-primary" | "owner-pick";
/** One side of a switch: name and masked fingerprint, never a value. */
export interface ConnRef { id: string; name: string; fp: Fingerprint | null }

/** One line of `<appDir>/claude-connection.history.jsonl` (host-only writer, last HISTORY_MAX_LINES lines kept). */
export interface ConnSwitchEvent {
  at: string;
  /** The machine's name (node name or hostname). */
  host: string;
  from: ConnRef | null;
  to: ConnRef | null;
  cause: ConnSwitchCause;
  /** Manager session ids that moved. */
  managers: string[];
  /** Workers that moved with their managers: their ids, or a count when ids are not known. */
  workers: number | string[];
  kind: ConnSwitchKind;
  /** A 429 without quota evidence: the connection only limits requests for the moment. */
  busy?: true;
  /** A 429 whose numbers showed the quota used up: the share used, 0-100. */
  usedPct?: number;
}

/** GET /api/claude/connections/history?limit= answer, newest first. */
export interface ConnHistoryView { events: ConnSwitchEvent[] }
