import { readFileSync } from "node:fs";
import { parseSnapshot } from "../policy/policy.eval.ts";
import { policySnapshotPath } from "../policy/policy.paths.ts";
import { DEFAULT_TEST_COMMANDS } from "../policy/policy.presets.ts";
import type { PolicySnapshot } from "../policy/policy.types.ts";

/**
 * What the hook and terminal runs decide against when there is no readable snapshot: protection off, no cells set, nothing
 * delegated. Only the always-on checks (owner channel, connection tokens, worker shell writes, approvals, sleep) and the
 * audit notices act, so a missing snapshot is never weaker than "protection off".
 */
export const BASELINE_SNAPSHOT: PolicySnapshot = (() => {
  const s: PolicySnapshot = {
    version: 3, compiledBy: "builtin-baseline", configSha: "", protect: "off", matrix: {}, testCommands: [...DEFAULT_TEST_COMMANDS], delegate: { caps: [], maxTtlMin: 0 },
  };
  for (const part of [s.matrix, s.testCommands, s.delegate.caps, s.delegate]) Object.freeze(part); // shared by every call: nobody changes it
  return Object.freeze(s);
})();

/** The compiled policy snapshot; null when there is none or it can't be read (protection off, for every reader). */
export function loadSnapshot(): PolicySnapshot | null {
  try {
    return parseSnapshot(readFileSync(policySnapshotPath(), "utf8"));
  } catch {
    return null; // missing, torn or an older version's: `doctor` reports it, a hook never does
  }
}
