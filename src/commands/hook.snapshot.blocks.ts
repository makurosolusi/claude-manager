import { readFileSync } from "node:fs";
import { sessionConflictContext } from "../policy/policy.conflicts.ts";
import { parseSnapshot } from "../policy/policy.eval.ts";
import { managerIdentity } from "../policy/policy.identity.ts";
import { policySnapshotPath } from "../policy/policy.paths.ts";
import type { HookInput, PolicySnapshot } from "../policy/policy.types.ts";

type Env = Record<string, string | undefined>;

/** The compiled policy snapshot, read the way `hook pre-tool-use` reads it; null when policy was never set up. */
export function loadSnapshot(): PolicySnapshot | null {
  let text: string;
  try {
    text = readFileSync(policySnapshotPath(), "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
  return parseSnapshot(text);
}

/** One snapshot-based block (identity, CLAUDE.md conflicts); a failure costs only this block (one stderr line), never the brain summary. */
function blockOrEmpty(what: string, build: (snap: PolicySnapshot | null) => string): string {
  try {
    return build(loadSnapshot());
  } catch (err) {
    process.stderr.write(`claude-manager hook session-start: ${what} skipped (${(err as NodeJS.ErrnoException).code ?? (err as Error).name})\n`);
    return "";
  }
}

/** The manager identity block for SessionStart; empty when it cannot be built. */
export const identityNote = (input: HookInput, env: Env): string => blockOrEmpty("identity", (snap) => managerIdentity(snap, input, env));

/** CLAUDE.md lines that contradict this manager's matrix row (v2.2.0); empty when none or on failure. */
export const conflictsNote = (input: HookInput, env: Env): string => blockOrEmpty("CLAUDE.md check", (snap) => sessionConflictContext(snap, input, env));
