import type { Config } from "../config/config.store.ts";
import type { Manifest } from "../install/install.manifest.ts";
import type { PolicyDesired } from "../install/settings.lists.ts";
import { delegateScope } from "./policy.delegation.ts";
import { effectivePolicy, matrixOf } from "./policy.effective.ts";
import { hookGroup, sleepHooks } from "./policy.hook.ts";
import { DEFAULT_TEST_COMMANDS, MAIN_ROW, OWNER_ONLY_TOKENS, ownerAskRules, SECRET_DENY_RULES } from "./policy.presets.ts";
import { requirePolicy } from "./policy.service.ts";
import { SLEEP_MAIN_ROW, sleepMainRow } from "./policy.sleep.ts";
import type { PolicyConfig, PolicyFs, PolicySnapshot } from "./policy.types.ts";
import { nodePolicyFs } from "./policy.eval.paths.ts";
import { sha256 } from "../storage/json.file.ts";

const DEFAULT_MODE_KEY = "permissions.defaultMode";
export const DENY_INSTEAD_KEY = "permissions.denyInsteadOfPrompting";

/**
 * What an enabled policy wants in its settings file: the owner mandate (§2.4), the hook, and opt-in defaultMode (§2.5).
 * While a sleep is set (v0.5.0): also `denyInsteadOfPrompting` and the sleep hook groups; the main group never changes.
 * `pushAllowed` (some row's push is allow): the push-family ask rules are left out, because Claude Code applies a settings
 * ask rule even over a hook `allow` (permissions docs, checked 2026-11-29), so they would void the owner's Allow. The hook
 * still asks for every other row; the `rm -r` rules stay. An identical rule the owner wrote is never ours, so it stays too.
 */
export function desiredSettings(policy: PolicyConfig, execPath?: string, devHook?: boolean, pushAllowed = false): PolicyDesired {
  const ask = ownerAskRules(pushAllowed);
  const entries = [
    ...ask.map((value) => ({ list: "permissions.ask" as const, value })),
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

/**
 * fileStatKey of each owned file whose content still hashes to its owned sha256 (stat taken before and after the read,
 * so a write during it is not recorded). The shadow check skips reading a file whose stat still matches (M6).
 */
function ownedStats(owned: Record<string, string>, fs: PolicyFs): Record<string, string> {
  const out: Record<string, string> = {};
  if (!fs.statKey) return out;
  for (const [path, sha] of Object.entries(owned)) {
    try {
      const before = fs.statKey(path);
      const text = before === null ? null : fs.readText(path);
      if (text !== null && sha256(text) === sha && fs.statKey(path) === before) out[path] = before!;
    } catch (err) {
      // Not recorded is the safe default (the hook hashes that file); an unreadable agent file must not block a compile.
      if (!(err instanceof Error && err.message.startsWith("policy "))) throw err;
    }
  }
  return out;
}

/** The compiled snapshot (§2.6). `owned` = every managed agent file → the sha256 the installer recorded for it. */
export function compileSnapshot(config: Config, manifest: Manifest, fs: PolicyFs = nodePolicyFs): PolicySnapshot {
  const policy = requirePolicy(config);
  const owned: Record<string, string> = {};
  for (const rec of Object.values(manifest.installs)) for (const [path, file] of Object.entries(rec.files)) owned[path] = file.sha256;
  const ownedStat = ownedStats(owned, fs);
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
  if (Object.keys(ownedStat).length) snapshot.ownedStat = ownedStat;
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
