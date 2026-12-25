import { whyOf } from "../claude/claude.oneshot.ts";
import type { ConnHealthNow } from "../claude/connections.types.ts";
import type { SayFacts } from "../needs/needs.types.ts";
import { claudeHealth, type ClaudeHealthFacts } from "./health.claude.ts";
import type { ManagerRecord } from "./host.types.ts";

export type Severity = "info" | "warn" | "error";

/** The one button a warning offers; `verb` + `args` are what the dashboard sends back (PLAN/10 §7.5). */
export interface PrimaryAction {
  label: string;
  verb: string;
  args: Record<string, unknown>;
}

export interface Warning {
  code: string;
  severity: Severity;
  message: string;
  /** What `message` and the button name, for the page's own words by `code`; masked wherever `message` is. Absent when the code says it all. */
  facts?: SayFacts;
  primaryAction: PrimaryAction;
  /** Claude Code warnings: the binary checked and when (the banner's path and "Last checked"); the dashboard masks the path in privacy mode. */
  claude?: { path: string | null; checkedAt: string | null };
}

/** Facts the host gathers per manager; `health` itself does no I/O. */
export interface HealthContext {
  now: number;
  transcriptExists: boolean;
  vaultCopy: boolean;
  /** Effective cleanupPeriodDays across settings layers (default 30). */
  cleanupPeriodDays: number;
  transcriptMtimeMs: number | null;
  contextPct: number | null;
  /** A resume failed with a parse / "no conversation" error even after the path retry. */
  resumeBroken: boolean;
  brainFailure: string | null;
  /** When that trouble began: a later one is a new warning, also to a page that closed the earlier. */
  brainFailedAt?: string;
  claudeVersion: string | null;
  /** The host's last Claude Code check (path, when, why it failed, other installs); unset = only `claudeVersion` is known. */
  claude?: ClaudeHealthFacts;
  /** Settings keys that managed (enterprise) settings override; empty = none. */
  managedBlocking: string[];
  crashMaxResumes: number;
}

const MS_PER_DAY = 86_400_000;
const MS_PER_SEC = 1000;
/** Warn this many days before Claude Code would delete the transcript. */
export const CLEANUP_MARGIN_DAYS = 5;

const act = (label: string, verb: string, args: Record<string, unknown>): PrimaryAction => ({ label, verb, args });
const resume = (label: string, note = false) => act(label, "recover", { how: "resume", ...(note ? { note: true } : {}) });
const fromVault = () => act("Restore from vault and continue", "recover", { how: "vault" });
// A fresh pinned manager in the same cwd whose first turn hands over the brain, open tasks and last messages.
const startNew = () => act("Start a new manager with the project brain", "recover", { how: "brain" });

/** Host-level warnings (not tied to one manager), listed in `ping` until dismissed with `health.dismiss { code }`. */
export const DISMISS_VERB = "health.dismiss";
const dismissable = (code: string, message: string, facts?: SayFacts): Warning => ({ code, severity: "warn", message, ...(facts ? { facts } : {}), primaryAction: act("Dismiss", DISMISS_VERB, { code }) });
/** `savedAs`: the copy's name; when moving the file failed, why stands behind it in brackets (host.state.ts) and may name a path, so there are no facts. */
export const stateCorruptWarning = (savedAs: string) => dismissable("state-corrupt", `State file was corrupt; saved as ${savedAs}`, savedAs.includes(" (") ? undefined : { file: savedAs });
export const orphansWarning = (n: number) => dismissable("orphans-stopped", `Stopped ${n} claude process${n === 1 ? "" : "es"} left running by the previous host.`, { count: n });

export { versionBelow } from "../claude/claude.versions.ts";

/** How many messages of his wait in the note because the last child never read them. While an automatic resume is due they go with that one. */
export const unsentCount = (record: ManagerRecord): number => (record.note && !record.resumeAt ? record.unread?.his ?? 0 : 0);

/** Every warning for one manager (§7.5, plus version and managed-settings checks); each has exactly one primary action. */
export function health(record: ManagerRecord, ctx: HealthContext): Warning[] {
  const out: Warning[] = [];
  const add = (code: string, severity: Severity, message: string, primaryAction: PrimaryAction, facts?: SayFacts) => out.push({ code, severity, message, ...(facts ? { facts } : {}), primaryAction });

  if (record.transcriptPath !== null && !ctx.transcriptExists) {
    if (ctx.vaultCopy) add("session-missing", "warn", "The session transcript is missing; a vault copy exists.", fromVault());
    else add("session-missing-no-vault", "error", "The session transcript is missing and there is no vault copy.", startNew());
  } else if (ctx.transcriptMtimeMs !== null && ctx.now - ctx.transcriptMtimeMs > (ctx.cleanupPeriodDays - CLEANUP_MARGIN_DAYS) * MS_PER_DAY) {
    add("transcript-aging", "info", ctx.vaultCopy ? "Claude Code may delete this transcript soon. Saved in vault." : "Claude Code may delete this transcript soon.", resume("Continue manager"), { vault: ctx.vaultCopy });
  }
  if (ctx.resumeBroken) add("session-broken", "error", "The session cannot be resumed.", startNew());

  const exit = record.exit;
  const unsent = unsentCount(record);
  if (unsent) {
    const more = unsent > 1 ? ` and ${unsent - 1} more` : "";
    add("message-unsent", "warn", `Not sent, the chat stopped before it read this: “${record.unread!.said ?? ""}”${more}`, resume("Send it now", true), { said: record.unread!.said ?? "", more: unsent - 1 });
  }
  if (exit?.reason === "crash-loop") add("crash-loop", "error", `Crashed ${ctx.crashMaxResumes} times in a short time; automatic resume stopped.`, resume("Resume"), { times: ctx.crashMaxResumes });
  else if (exit?.reason === "crash-unsafe") add("crash-unsafe", "warn", "It crashed while a git or approval-gated action was open; check the result before it retries.", resume("Resume and tell it what happened", true));
  else if (exit?.reason === "crash" && record.resumeAt) {
    const secs = Math.max(0, Math.ceil((Date.parse(record.resumeAt) - ctx.now) / MS_PER_SEC));
    add("crash-resuming", "warn", `Resuming after crash in ${secs} s · ${record.restarts.length}/${ctx.crashMaxResumes}`, resume("Resume now"), { secs, tries: record.restarts.length, max: ctx.crashMaxResumes });
  } else if (exit?.reason === "crash") add("crashed", "warn", "Claude stopped unexpectedly.", resume("Resume"));
  else if (exit?.reason === "startup-failed") add("startup-failed", "error", exit.detail ? `Startup failed: ${exit.detail}` : "Startup failed.", act("Retry", "recover", { how: "resume" }), { detail: exit.detail || null });
  else if (exit?.reason === "missing-transcript") {
    add("missing-transcript", "error", ctx.vaultCopy ? "Claude Code has no conversation for this session; a vault copy exists." : "Claude Code has no conversation for this session and there is no vault copy.", ctx.vaultCopy ? fromVault() : startNew(), { vault: ctx.vaultCopy });
  } else if (exit?.reason === "host-restart" && !unsent /* the same button */) add("host-restart", "warn", "Cut off by a restart in the middle of the work.", resume("Resume", true));
  else if (exit?.reason === "bg-session") {
    add("bg-session", "warn", "This session is running in the background in another claude process.", act("Copy to a new manager", "continue", { sessionId: record.id, mode: "fork" }));
  }

  if (ctx.brainFailure) {
    // Only the model run's own error says something about the account: a file's "permission denied" is no sign-in.
    const kind = ctx.brainFailure.startsWith("brain summarizer failed") ? whyOf(ctx.brainFailure) : "other";
    const because = kind === "limit" ? ": the Claude usage limit is reached" : kind === "signin" ? ": Claude needs you to sign in again" : "";
    add("brain-failing", "warn", `Project memory isn't saved yet${because}. It is tried again by itself.`, act("Retry", "checkpoint", {}), { why: ctx.brainFailure, kind, ...(ctx.brainFailedAt ? { since: ctx.brainFailedAt } : {}) });
  }
  out.push(...claudeHealth(record, ctx));
  if (ctx.managedBlocking.length) add("managed-blocking", "warn", `Managed settings override: ${ctx.managedBlocking.join(", ")}.`, act("Review managed settings", "settings.managed", { keys: ctx.managedBlocking }), { keys: ctx.managedBlocking.join(", ") });
  return out;
}

/** What `connectionHealth` needs about a manager's stamped connection, gathered by the host (connection.failover.ts). */
export interface ConnectionFacts {
  /** Health of the stamped entry now; null when the stamp names no listed entry. */
  entry: ConnHealthNow | null;
  /** The stamped entry was removed or its token replaced since the child started. */
  stale: boolean;
  /** Name of the entry the next spawn would use; null when none is usable. */
  next: string | null;
  /** No entry usable: when the earliest one frees up (ISO). */
  waitUntil: string | null;
  /** Credential names in the host's own env that no listed entry carries (chats ignore them now). */
  hostEnvIgnored: string[];
}

/** Restart verb of the connection warnings (`connection.restart`): once the child is quiet, on the same session. */
export const CONNECTION_RESTART_VERB = "connection.restart";
/** Not a host verb: the dashboard links it to Settings › Claude › Connections. */
export const CONNECTIONS_PAGE_VERB = "connections.page";
/** Not a host verb: the model notices link it to Settings › Models. */
export const MODELS_PAGE_VERB = "models.page";
/** Moves the host env's token into the list (`connections.importHostEnv`), the owner's one click. */
export const IMPORT_HOST_ENV_VERB = "connections.importHostEnv";

/** Connection warnings for one manager: a settings override, a failed terminal connection, a wait for a reset, a stale stamp. */
export function connectionHealth(rec: ManagerRecord, f: ConnectionFacts): Warning[] {
  const conn = rec.conn;
  const running = rec.pid !== null;
  const hostEnv: Warning[] = f.hostEnvIgnored.length ? [{ code: "connection-host-env-ignored", severity: "info", message: `The host's environment sets ${f.hostEnvIgnored.join(", ")}; chats no longer use it. Move it to Connections to keep using it.`, facts: { names: f.hostEnvIgnored.join(", ") }, primaryAction: act("Move to Connections", IMPORT_HOST_ENV_VERB, {}) }] : [];
  if (!conn) return hostEnv;
  if (conn.source.startsWith("settings:")) {
    const scope = conn.source.slice("settings:".length);
    return [{ code: "connection-settings-override", severity: "error", message: `A Claude settings file (${scope}) sets the connection for this project, so failover cannot work. Move it to Connections.`, facts: { scope }, primaryAction: act("Open Connections", CONNECTIONS_PAGE_VERB, {}) }];
  }
  if (running && rec.mode === "terminal" && f.entry && f.entry.status !== "ok" && f.next) {
    const state = f.entry.status === "dead" ? "rejected" : "exhausted";
    return [{ code: "connection-failed-terminal", severity: "warn", message: `Connection ${conn.name ?? "?"} is ${state}; a terminal session does not switch by itself.`, facts: { name: conn.name ?? null, rejected: state === "rejected", next: f.next }, primaryAction: act(`Restart with ${f.next}`, CONNECTION_RESTART_VERB, {}) }];
  }
  if (!running && rec.exit?.reason === "connection" && f.waitUntil) {
    return [{ code: "connection-waiting", severity: "warn", message: `Every Claude connection is exhausted; this chat resumes at ${f.waitUntil}.`, facts: { until: f.waitUntil }, primaryAction: resume("Resume now") }];
  }
  if (!running && rec.exit?.reason === "connection" && !f.next) {
    return [{ code: "connection-none-usable", severity: "error", message: f.entry?.reason === "billing" ? `The balance of ${conn.name ?? "the connection"} is empty; this chat waits and goes on by itself when a connection works again.` : "Every Claude connection was rejected; this chat waits until you replace a token (it resumes by itself then).", facts: { billing: f.entry?.reason === "billing", name: conn.name ?? null }, primaryAction: act("Open Connections", CONNECTIONS_PAGE_VERB, {}) }];
  }
  if (running && f.stale) {
    return [{ code: "connection-stale", severity: "info", message: `The connection list changed; this session still uses ${conn.name ?? "its old connection"}.`, facts: { name: conn.name ?? null }, primaryAction: act("Restart when idle", CONNECTION_RESTART_VERB, {}) }];
  }
  return hostEnv;
}
