import { CliError } from "../cli.error.ts";
import type { PolicyConfig, SleepRestore } from "./policy.types.ts";

// `sleep on --fix` / PUT { fix: true }: the settings sleep needs, changed for the night and undone on wake. Node-free:
// the web imports `sleepFixes` for the confirm dialog. The preset is never one of them: every preset can hold a sleep.

/** One change `--fix` makes, with the owner-facing line the confirm dialog and the CLI print. */
export interface SleepFix { key: keyof SleepRestore; label: string }

/** The changes sleep needs on `p`, in apply order; empty when sleep can start as is. */
export function sleepFixes(p: Pick<PolicyConfig, "enabled" | "scope"> & { escalate?: boolean | null }): SleepFix[] {
  const out: SleepFix[] = [];
  if (!p.enabled) out.push({ key: "enabled", label: "Turn the permission policy on" });
  if (p.escalate !== true) out.push({ key: "escalate", label: "Turn on worker escalation (workers report to the manager instead of prompting)" });
  if (p.scope !== "user") out.push({ key: "scope", label: "Move the policy from project scope to user scope (your rows and cells are kept)" });
  return out;
}

/** `policy` with every fix applied, and what to put back on wake (undefined when nothing changed). */
export function applySleepFixes(policy: PolicyConfig): { policy: PolicyConfig; restore?: SleepRestore } {
  const fixes = new Set(sleepFixes(policy).map((f) => f.key));
  if (!fixes.size) return { policy };
  const next = { ...policy };
  const restore: SleepRestore = {};
  if (fixes.has("enabled")) {
    next.enabled = true;
    restore.enabled = false;
  }
  if (fixes.has("escalate")) {
    next.escalate = true;
    restore.escalate = policy.escalate === false ? false : null;
  }
  // Overrides stay as they are: a scope move here is not a preset re-apply (applyPreset would reset them).
  if (fixes.has("scope")) {
    next.scope = "user";
    delete next.projectDir;
    restore.scope = { projectDir: policy.projectDir! };
  }
  return { policy: next, restore };
}

/** `policy` with the pre-sleep values from `restore` put back. */
export function undoSleepFixes(policy: PolicyConfig, restore: SleepRestore): PolicyConfig {
  const next = { ...policy };
  if (restore.enabled === false) next.enabled = false;
  if (restore.escalate === false) next.escalate = false;
  else if (restore.escalate === null) delete next.escalate;
  if (restore.scope) {
    next.scope = "project";
    next.projectDir = restore.scope.projectDir;
  }
  return next;
}

/** Throws a 400 CliError unless `v` has the SleepRestore shape (assertPolicy checks the restored projectDir on wake). */
export function assertSleepRestore(v: unknown): asserts v is SleepRestore {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new CliError("sleep.restore: expected an object");
  const r = v as Record<string, unknown>;
  const extra = Object.keys(r).find((k) => k !== "enabled" && k !== "escalate" && k !== "scope");
  if (extra) throw new CliError(`sleep.restore: unknown field "${extra}"`);
  if (r.enabled !== undefined && r.enabled !== false) throw new CliError("sleep.restore.enabled: expected false");
  if (r.escalate !== undefined && r.escalate !== false && r.escalate !== null) throw new CliError("sleep.restore.escalate: expected false or null");
  const s = r.scope as { projectDir?: unknown } | null | undefined;
  if (s !== undefined && (!s || typeof s.projectDir !== "string" || !s.projectDir)) throw new CliError("sleep.restore.scope.projectDir: expected a path");
}
