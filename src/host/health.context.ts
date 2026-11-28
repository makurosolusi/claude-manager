import { existsSync } from "node:fs";
import { loadManifest } from "../install/install.manifest.ts";
import { claudeVersionAtLeast } from "../policy/policy.hook.ts";
import type { HealthContext } from "./health.ts";
import type { ManagerRecord } from "./host.types.ts";
import { hasVaultCopy } from "./vault.ts";

/** The Claude Code version the manager spike was tested on; older ones get a `claude-outdated` warning. */
export const MIN_CLAUDE = "2.1.332";
const DEFAULT_CLEANUP_DAYS = 30;

/** Facts that don't depend on one manager; the host keeps them fresh. */
export interface HostFacts {
  /** `claude --version` read once at host start; null = not known (yet). */
  claudeVersion: string | null;
  /** The manifest has a policy record; true until the first read so a slow start doesn't warn. */
  policyInstalled: boolean;
  crashMaxResumes: number;
}

/** `claude --version` once; null when claude is missing or the output is unparsable. */
export async function readClaudeVersion(run?: () => Promise<string | null>): Promise<string | null> {
  return (await claudeVersionAtLeast(MIN_CLAUDE, run)).version;
}

/** Whether the install manifest records an applied policy. Throws with context when the manifest is broken. */
export async function readPolicyInstalled(): Promise<boolean> {
  return (await loadManifest()).policy !== undefined;
}

/** The per-manager context for `health()`: transcript and vault are checked now, the rest comes from `facts`. */
export function healthContext(rec: ManagerRecord, facts: HostFacts, now = Date.now()): HealthContext {
  return {
    now,
    transcriptExists: rec.transcriptPath === null || existsSync(rec.transcriptPath),
    vaultCopy: hasVaultCopy(rec.id),
    // ponytail: v0.6.1 gathers the effective cleanup age, transcript mtime, context fill, resume and brain state; defaults until then.
    cleanupPeriodDays: DEFAULT_CLEANUP_DAYS, transcriptMtimeMs: null, contextPct: null, resumeBroken: false, brainFailure: null,
    claudeVersion: facts.claudeVersion, minClaudeVersion: MIN_CLAUDE, policyInstalled: facts.policyInstalled, managedBlocking: [],
    crashMaxResumes: facts.crashMaxResumes,
  };
}
