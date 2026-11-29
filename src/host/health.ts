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
  primaryAction: PrimaryAction;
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
  claudeVersion: string | null;
  minClaudeVersion: string;
  policyInstalled: boolean;
  /** Settings keys that managed (enterprise) settings override; empty = none. */
  managedBlocking: string[];
  crashMaxResumes: number;
}

const MS_PER_DAY = 86_400_000;
const MS_PER_SEC = 1000;
/** Warn this many days before Claude Code would delete the transcript. */
export const CLEANUP_MARGIN_DAYS = 5;
/** `context-full` from this fill; the host already forced a checkpoint at 80 % (host.brain CONTEXT_CHECKPOINT_PCT). */
export const CONTEXT_WARN_PCT = 90;

const act = (label: string, verb: string, args: Record<string, unknown>): PrimaryAction => ({ label, verb, args });
const resume = (label: string, note = false) => act(label, "recover", { how: "resume", ...(note ? { note: true } : {}) });
const fromVault = () => act("Restore from vault and continue", "recover", { how: "vault" });
// A fresh pinned manager in the same cwd whose first turn hands over the brain, open tasks and last messages.
const startNew = () => act("Start a new manager with the project brain", "recover", { how: "brain" });

/** Host-level warnings (not tied to one manager), listed in `ping` until dismissed with `health.dismiss { code }`. */
export const DISMISS_VERB = "health.dismiss";
const dismissable = (code: string, message: string): Warning => ({ code, severity: "warn", message, primaryAction: act("Dismiss", DISMISS_VERB, { code }) });
export const stateCorruptWarning = (savedAs: string) => dismissable("state-corrupt", `State file was corrupt; saved as ${savedAs}`);
export const orphansWarning = (n: number) => dismissable("orphans-stopped", `Stopped ${n} claude process${n === 1 ? "" : "es"} left running by the previous host.`);

/** True when dotted version `a` is lower than `b`; missing or non-numeric parts count as 0. */
export function versionBelow(a: string, b: string): boolean {
  const pa = a.split(".").map((x) => parseInt(x, 10) || 0);
  const pb = b.split(".").map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d < 0;
  }
  return false;
}

/** Every warning for one manager (§7.5, plus policy, version and managed-settings checks); each has exactly one primary action. */
export function health(record: ManagerRecord, ctx: HealthContext): Warning[] {
  const out: Warning[] = [];
  const add = (code: string, severity: Severity, message: string, primaryAction: PrimaryAction) => out.push({ code, severity, message, primaryAction });

  if (record.transcriptPath !== null && !ctx.transcriptExists) {
    if (ctx.vaultCopy) add("session-missing", "warn", "The session transcript is missing; a vault copy exists.", fromVault());
    else add("session-missing-no-vault", "error", "The session transcript is missing and there is no vault copy.", startNew());
  } else if (ctx.transcriptMtimeMs !== null && ctx.now - ctx.transcriptMtimeMs > (ctx.cleanupPeriodDays - CLEANUP_MARGIN_DAYS) * MS_PER_DAY) {
    add("transcript-aging", "info", ctx.vaultCopy ? "Claude Code may delete this transcript soon. Saved in vault." : "Claude Code may delete this transcript soon.", resume("Continue manager"));
  }
  if (ctx.resumeBroken) add("session-broken", "error", "The session cannot be resumed.", startNew());

  const exit = record.exit;
  if (exit?.reason === "crash-loop") add("crash-loop", "error", `Crashed ${ctx.crashMaxResumes} times in a short time; automatic resume stopped.`, resume("Resume"));
  else if (exit?.reason === "crash-unsafe") add("crash-unsafe", "warn", "It crashed while a git or approval-gated action was open; check the result before it retries.", resume("Resume and tell it what happened", true));
  else if (exit?.reason === "crash" && record.resumeAt) {
    const secs = Math.max(0, Math.ceil((Date.parse(record.resumeAt) - ctx.now) / MS_PER_SEC));
    add("crash-resuming", "warn", `Resuming after crash in ${secs} s · ${record.restarts.length}/${ctx.crashMaxResumes}`, resume("Resume now"));
  } else if (exit?.reason === "crash") add("crashed", "warn", "The manager process crashed.", resume("Resume"));
  else if (exit?.reason === "startup-failed") add("startup-failed", "error", exit.detail ? `Startup failed: ${exit.detail}` : "Startup failed.", act("Retry", "recover", { how: "resume" }));
  else if (exit?.reason === "missing-transcript") {
    add("missing-transcript", "error", ctx.vaultCopy ? "Claude Code has no conversation for this session; a vault copy exists." : "Claude Code has no conversation for this session and there is no vault copy.", ctx.vaultCopy ? fromVault() : startNew());
  } else if (exit?.reason === "host-restart") add("host-restart", "warn", "The host restarted while this manager was working.", resume("Resume and tell it what happened", true));
  else if (exit?.reason === "bg-session") {
    add("bg-session", "warn", "This session is running in the background in another claude process.", act("Copy to a new manager", "continue", { sessionId: record.id, mode: "fork" }));
  }

  if (ctx.contextPct !== null && ctx.contextPct >= CONTEXT_WARN_PCT) add("context-full", "warn", `Context is ${Math.round(ctx.contextPct)}% full.`, act("Checkpoint now", "checkpoint", {}));
  if (ctx.brainFailure) add("brain-failing", "warn", `Brain checkpoints are failing: ${ctx.brainFailure}`, act("Retry", "checkpoint", {}));
  if (ctx.claudeVersion !== null && versionBelow(ctx.claudeVersion, ctx.minClaudeVersion)) {
    add("claude-outdated", "error", `Claude Code ${ctx.claudeVersion} is older than the required ${ctx.minClaudeVersion}.`, act("Update Claude Code", "claude.update", {}));
  }
  if (!ctx.policyInstalled) add("policy-missing", "warn", "The policy is on but not applied, so the double-writer guard is off.", act("Enable policy", "policy.enable", {}));
  if (ctx.managedBlocking.length) add("managed-blocking", "warn", `Managed settings override: ${ctx.managedBlocking.join(", ")}.`, act("Review managed settings", "settings.managed", { keys: ctx.managedBlocking }));
  return out;
}
