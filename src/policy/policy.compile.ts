import pkg from "../../package.json" with { type: "json" };
import type { Config } from "../config/config.store.ts";
import { type Manifest, skippedPresets } from "../install/install.manifest.ts";
import type { PolicyDesired } from "../install/settings.lists.ts";
import { sha256 } from "../storage/json.file.ts";
import { delegationOf } from "./policy.delegation.ts";
import { effectivePolicy, extraPathsSnapshot, matrixOf } from "./policy.effective.ts";
import { hookGroup, sleepHooks } from "./policy.hook.ts";
import { DEFAULT_TEST_COMMANDS, SECRET_DENY_RULES } from "./policy.presets.ts";
import { requirePolicy } from "./policy.service.ts";
import type { PolicyConfig, PolicyRow, PolicySnapshot } from "./policy.types.ts";

const DEFAULT_MODE_KEY = "permissions.defaultMode";
export const DENY_INSTEAD_KEY = "permissions.denyInsteadOfPrompting";

/** True when some row allows `secrets`: Claude Code applies a settings deny over a hook allow, so the deny rules must go. */
export const secretsAllowed = (rows: readonly PolicyRow[]): boolean => rows.some((r) => r.cells.secrets?.decision === "allow");

/**
 * What an enabled policy wants in its settings file: the hook, the secret deny rules (only while no row allows
 * secrets) and opt-in defaultMode. Never `permissions.ask`: a settings ask prompts even over a hook allow, so `rm -r`
 * is the `delete` matrix cell instead; a re-apply removes the ask rules earlier versions recorded. While asleep, also
 * `denyInsteadOfPrompting` and the sleep hook groups (sleep scope "all" only). Push is enforced by the hook alone. Written only on an explicit
 * apply or sleep on/off, never at runtime.
 */
export function desiredSettings(policy: PolicyConfig, rows: readonly PolicyRow[], execPath?: string, devHook?: boolean): PolicyDesired {
  const deny = secretsAllowed(rows) ? [] : SECRET_DENY_RULES;
  const entries = deny.map((value) => ({ list: "permissions.deny" as const, value }));
  const keys: Record<string, unknown> = policy.defaultMode === "acceptEdits" ? { [DEFAULT_MODE_KEY]: "acceptEdits" } : {};
  const desired: PolicyDesired = { entries, hook: hookGroup(execPath, devHook), keys };
  // Scope "managers" writes nothing here: the host passes the key and the sleep hooks to its managers per spawn.
  if (policy.sleep && (policy.sleep.scope ?? "all") === "all") {
    keys[DENY_INSTEAD_KEY] = true;
    desired.extraHooks = sleepHooks(execPath, devHook);
  }
  return desired;
}

/** The compiled v2 snapshot (§2.6), stamped with the package version and the policy's sha256. `_manifest`: v1 callers. */
export function compileSnapshot(config: Config, manifest?: Manifest): PolicySnapshot {
  const policy = requirePolicy(config);
  const { caps, maxTtlMin } = delegationOf(policy);
  const rows = effectivePolicy(config, skippedPresets(manifest));
  const snapshot: PolicySnapshot = {
    version: 2,
    compiledBy: pkg.version,
    configSha: sha256(JSON.stringify(policy)),
    matrix: matrixOf(rows),
    testCommands: [...(policy.testCommands ?? DEFAULT_TEST_COMMANDS)],
    delegate: { caps, maxTtlMin },
    mainUsesAgentRow: policy.mainUsesAgentRow !== false,
    workersAskManager: policy.workersAskManager !== false,
    handbackGuard: policy.handbackGuard !== false,
  };
  const extraPaths = extraPathsSnapshot(rows);
  if (extraPaths) snapshot.extraPaths = extraPaths;
  if (policy.scope === "project" && policy.projectDir) snapshot.projectDir = policy.projectDir;
  if (policy.sleep) {
    const { since, until, projectDir, maxContinues, scope } = policy.sleep;
    snapshot.sleep = { since, until, projectDir, maxContinues, scope: scope ?? "all" };
  }
  return snapshot;
}
