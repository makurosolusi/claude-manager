import pkg from "../../package.json" with { type: "json" };
import type { Config } from "../config/config.store.ts";
import { type Manifest, skippedPresets } from "../install/install.manifest.ts";
import type { PolicyDesired } from "../install/settings.lists.ts";
import { sha256 } from "../storage/json.file.ts";
import { delegationOf } from "./policy.delegation.ts";
import { effectivePolicy, matrixOf } from "./policy.effective.ts";
import { hookGroup, messageLockHook, promptHook, sleepHooks } from "./policy.hook.ts";
import { DEFAULT_TEST_COMMANDS } from "./policy.presets.ts";
import { requirePolicy } from "./policy.service.ts";
import type { PolicyConfig, PolicySnapshot } from "./policy.types.ts";
import { presetKeys } from "./preset.settings.ts";

export const DENY_INSTEAD_KEY = "permissions.denyInsteadOfPrompting";

/**
 * What the policy wants in its settings file: the PreToolUse hook; with protection on, the owner-order hook; while
 * asleep with scope "all", the sleep hooks (and, with protection on, `denyInsteadOfPrompting`). Never a permission rule:
 * a re-apply removes the ones 2.x recorded. A picked preset adds Claude Code's own starting mode. Scope "managers" writes nothing: the host passes both per spawn.
 */
export function desiredSettings(policy: PolicyConfig, execPath?: string, devHook?: boolean): PolicyDesired {
  const guard = policy.protect !== "off";
  const asleep = !!policy.sleep && (policy.sleep.scope ?? "all") === "all";
  const extraHooks = [messageLockHook(execPath, devHook), ...(guard ? [promptHook(execPath, devHook)] : []), ...(asleep ? sleepHooks(execPath, devHook, guard) : [])];
  return { entries: [], hook: hookGroup(execPath, devHook), keys: { ...presetKeys(policy), ...(asleep && guard ? { [DENY_INSTEAD_KEY]: true } : {}) }, extraHooks };
}

/** The compiled snapshot, stamped with the package version and the policy's sha256. */
export function compileSnapshot(config: Config, manifest?: Manifest): PolicySnapshot {
  const policy = requirePolicy(config);
  const snapshot: PolicySnapshot = {
    version: 3,
    compiledBy: pkg.version,
    configSha: sha256(JSON.stringify(policy)),
    protect: policy.protect,
    matrix: matrixOf(effectivePolicy(config, skippedPresets(manifest))),
    testCommands: [...(policy.testCommands ?? DEFAULT_TEST_COMMANDS)],
    delegate: delegationOf(policy),
  };
  if (policy.sleep) {
    const { since, until, projectDir, maxContinues, scope } = policy.sleep;
    snapshot.sleep = { since, until, projectDir, maxContinues, scope: scope ?? "all" };
  }
  return snapshot;
}
