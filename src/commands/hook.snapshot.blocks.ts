import { readFileSync } from "node:fs";
import { parseSnapshot } from "../policy/policy.eval.ts";
import { policySnapshotPath } from "../policy/policy.paths.ts";
import type { PolicySnapshot } from "../policy/policy.types.ts";

/** The compiled policy snapshot; null when there is none or it can't be read (protection off, for every reader). */
export function loadSnapshot(): PolicySnapshot | null {
  try {
    return parseSnapshot(readFileSync(policySnapshotPath(), "utf8"));
  } catch {
    return null; // missing, torn or an older version's: `doctor` reports it, a hook never does
  }
}
