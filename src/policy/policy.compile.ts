import type { Config } from "../config/config.store.ts";
import type { Manifest } from "../install/install.manifest.ts";
import type { PolicyDesired } from "../install/settings.lists.ts";
import { effectivePolicy, matrixOf } from "./policy.effective.ts";
import { hookGroup } from "./policy.hook.ts";
import { DEFAULT_TEST_COMMANDS, OWNER_ASK_RULES, OWNER_ONLY_TOKENS, SECRET_DENY_RULES } from "./policy.presets.ts";
import { requirePolicy } from "./policy.service.ts";
import type { PolicyConfig, PolicySnapshot } from "./policy.types.ts";

const DEFAULT_MODE_KEY = "permissions.defaultMode";

/** What an enabled policy wants in its settings file: the owner mandate (§2.4), the hook, and opt-in defaultMode (§2.5). */
export function desiredSettings(policy: PolicyConfig, execPath?: string, devHook?: boolean): PolicyDesired {
  const entries = [
    ...OWNER_ASK_RULES.map((value) => ({ list: "permissions.ask" as const, value })),
    ...SECRET_DENY_RULES.map((value) => ({ list: "permissions.deny" as const, value })),
  ];
  const keys = policy.defaultMode === "acceptEdits" ? { [DEFAULT_MODE_KEY]: "acceptEdits" } : {};
  return { entries, hook: hookGroup(execPath, devHook), keys };
}

/** The compiled snapshot (§2.6). `owned` = every managed agent file → the sha256 the installer recorded for it. */
export function compileSnapshot(config: Config, manifest: Manifest): PolicySnapshot {
  const policy = requirePolicy(config);
  const owned: Record<string, string> = {};
  for (const rec of Object.values(manifest.installs)) for (const [path, file] of Object.entries(rec.files)) owned[path] = file.sha256;
  const snapshot: PolicySnapshot = {
    version: 1,
    matrix: matrixOf(effectivePolicy(config)),
    testCommands: [...(policy.testCommands ?? DEFAULT_TEST_COMMANDS)],
    ownerOnly: [...OWNER_ONLY_TOKENS],
    owned,
    escalate: policy.escalate === true,
  };
  if (policy.scope === "project" && policy.projectDir) snapshot.projectDir = policy.projectDir;
  return snapshot;
}
