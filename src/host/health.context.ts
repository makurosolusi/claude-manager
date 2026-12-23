import { existsSync } from "node:fs";
import type { InstallMethod } from "../claude/claude.installs.ts";
import type { ClaudeNewest } from "../claude/claude.newest.ts";
import { CLAUDE_TESTED_FLOOR } from "../claude/claude.versions.ts";
import type { HealthContext } from "./health.ts";
import type { ManagerRecord } from "./host.types.ts";
import { hasVaultCopy } from "./vault.ts";

/** The oldest tested Claude Code release (claude.versions.ts); how far below it matters comes from the tested-versions table. */
export const MIN_CLAUDE = CLAUDE_TESTED_FLOOR;
const DEFAULT_CLEANUP_DAYS = 30;

/** Facts that don't depend on one manager; the host keeps them fresh. */
export interface HostFacts {
  /** `claude --version` of the binary the host spawns, re-read every few minutes and after `claude.update`; null = not known (yet). */
  claudeVersion: string | null;
  /** The binary the host spawns (the one resolver, claude.bin.ts); null = not found. */
  claudePath?: string | null;
  /** The last version check (ISO), successful or not. */
  claudeCheckedAt?: string | null;
  /** Why the last check read no version: `claudeVersion` is then older than the check and gets no outdated warning. */
  claudeReadError?: string | null;
  /** The host's binary first (`wins`), then every other `claude` on PATH and in the install folders. */
  claudeInstalls?: ClaudeInstallFact[];
  /** The newest version picked over PATH's, or that this was undone (claude.newest.ts). */
  claudeNewest?: ClaudeNewest | null;
  crashMaxResumes: number;
}

/** One `claude` found on this machine and the version it reports (null = unreadable). */
export interface ClaudeInstallFact { path: string; method: InstallMethod; version: string | null; wins: boolean }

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
    vaultCopy: hasVaultCopy(rec.sessionId ?? rec.id),
    // ponytail: the effective cleanup age, transcript mtime and resume state are still defaults.
    cleanupPeriodDays: DEFAULT_CLEANUP_DAYS, transcriptMtimeMs: null, resumeBroken: false, ...brain,
    claudeVersion: facts.claudeVersion, managedBlocking: [],
    claude: { path: facts.claudePath ?? null, checkedAt: facts.claudeCheckedAt ?? null, readError: facts.claudeReadError ?? null, installs: facts.claudeInstalls ?? [], newest: facts.claudeNewest ?? null },
    crashMaxResumes: facts.crashMaxResumes,
  };
}
