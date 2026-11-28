import type { Config } from "../config/config.store.ts";
import type { Manifest } from "../install/install.manifest.ts";
import type { PolicyDesired } from "../install/settings.lists.ts";
import { delegateScope } from "./policy.delegation.ts";
import { effectivePolicy, matrixOf } from "./policy.effective.ts";
import { hookGroup, sleepHooks } from "./policy.hook.ts";
import { DEFAULT_TEST_COMMANDS, MAIN_ROW, OWNER_ASK_RULES, OWNER_ONLY_TOKENS, SECRET_DENY_RULES } from "./policy.presets.ts";
import { requirePolicy } from "./policy.service.ts";
import { SLEEP_MAIN_ROW, sleepMainRow } from "./policy.sleep.ts";
import type { PolicyConfig, PolicySnapshot } from "./policy.types.ts";

const DEFAULT_MODE_KEY = "permissions.defaultMode";
export const DENY_INSTEAD_KEY = "permissions.denyInsteadOfPrompting";

/**
 * What an enabled policy wants in its settings file: the owner mandate (§2.4), the hook, and opt-in defaultMode (§2.5).
 * While a sleep is set (v0.5.0): also `denyInsteadOfPrompting` and the sleep hook groups; the main group never changes.
 */
export function desiredSettings(policy: PolicyConfig, execPath?: string, devHook?: boolean): PolicyDesired {
  const entries = [
    ...OWNER_ASK_RULES.map((value) => ({ list: "permissions.ask" as const, value })),
    ...SECRET_DENY_RULES.map((value) => ({ list: "permissions.deny" as const, value })),
  ];
  const keys: Record<string, unknown> = policy.defaultMode === "acceptEdits" ? { [DEFAULT_MODE_KEY]: "acceptEdits" } : {};
  const desired: PolicyDesired = { entries, hook: hookGroup(execPath, devHook), keys };
  if (policy.sleep) {
    keys[DENY_INSTEAD_KEY] = true;
    desired.extraHooks = sleepHooks(execPath, devHook);
  }
  return desired;
}

/** The compiled snapshot (§2.6). `owned` = every managed agent file → the sha256 the installer recorded for it. */
export function compileSnapshot(config: Config, manifest: Manifest): PolicySnapshot {
  const policy = requirePolicy(config);
  const owned: Record<string, string> = {};
  for (const rec of Object.values(manifest.installs)) for (const [path, file] of Object.entries(rec.files)) owned[path] = file.sha256;
  const matrix = matrixOf(effectivePolicy(config));
  const snapshot: PolicySnapshot = {
    version: 1,
    matrix,
    testCommands: [...(policy.testCommands ?? DEFAULT_TEST_COMMANDS)],
    ownerOnly: [...OWNER_ONLY_TOKENS],
    owned,
    escalate: policy.escalate === true,
    delegate: delegateScope(policy),
  };
  if (policy.scope === "project" && policy.projectDir) snapshot.projectDir = policy.projectDir;
  // Autonomous can't hold a sleep (service 409), so the preset always has a sleep row here.
  if (policy.sleep) {
    const mainRow = sleepMainRow(policy.preset as keyof typeof SLEEP_MAIN_ROW, matrix[MAIN_ROW]!, policy.overrides[MAIN_ROW]);
    snapshot.sleep = { ...policy.sleep, mainRow };
  }
  // Only cells that still hold the temporary value: a cell changed since must never fall back to the old one.
  const temporary = (policy.temporary ?? []).filter((t) => Object.hasOwn(matrix, t.row) && matrix[t.row]![t.cap] === t.decision);
  if (temporary.length) snapshot.temporary = Object.fromEntries(temporary.map((t) => [`${t.row}.${t.cap}`, { until: t.until, fallback: t.from }]));
  return snapshot;
}
