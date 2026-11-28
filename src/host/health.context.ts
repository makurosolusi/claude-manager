import { existsSync } from "node:fs";
import { loadConfig } from "../config/config.store.ts";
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
  /** False only when the owner turned a policy on and the manifest has no applied record; true until the first read. */
  policyInstalled: boolean;
  crashMaxResumes: number;
}

/** `claude --version` once; null when claude is missing or the output is unparsable. */
export async function readClaudeVersion(run?: () => Promise<string | null>): Promise<string | null> {
  return (await claudeVersionAtLeast(MIN_CLAUDE, run)).version;
}

/**
 * False when config.json has the policy enabled but the install manifest records no applied policy (the guard the
 * owner expects is off). No policy, or a disabled one, is the owner's choice and stays quiet: a per-manager warning
 * about a host-wide setting would mark every manager. Throws with context when either file is broken.
 */
export async function readPolicyInstalled(): Promise<boolean> {
  const [config, manifest] = await Promise.all([loadConfig(), loadManifest()]);
  return config.policy?.enabled !== true || manifest.policy !== undefined;
}

/** What the host's brain knows about one manager (host.brain `healthFacts`). */
export interface BrainFacts {
  contextPct: number | null;
  brainFailure: string | null;
}
const NO_BRAIN: BrainFacts = { contextPct: null, brainFailure: null };

/** The per-manager context for `health()`: transcript and vault are checked now, the rest comes from `facts` and `brain`. */
export function healthContext(rec: ManagerRecord, facts: HostFacts, now = Date.now(), brain: BrainFacts = NO_BRAIN): HealthContext {
  return {
    now,
    transcriptExists: rec.transcriptPath === null || existsSync(rec.transcriptPath),
    vaultCopy: hasVaultCopy(rec.id),
    // ponytail: the effective cleanup age, transcript mtime and resume state are still defaults.
    cleanupPeriodDays: DEFAULT_CLEANUP_DAYS, transcriptMtimeMs: null, resumeBroken: false, ...brain,
    claudeVersion: facts.claudeVersion, minClaudeVersion: MIN_CLAUDE, policyInstalled: facts.policyInstalled, managedBlocking: [],
    crashMaxResumes: facts.crashMaxResumes,
  };
}
