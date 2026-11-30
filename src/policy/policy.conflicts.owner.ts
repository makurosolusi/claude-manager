import { gitRoot } from "../claude/claude.paths.ts";
import type { Config } from "../config/config.store.ts";
import { compileSnapshot } from "./policy.compile.ts";
import { type Conflict, findConflicts, managerRow, ruleFiles } from "./policy.conflicts.ts";

/**
 * CLAUDE.md vs the manager row of the stored policy, for doctor and GET /api/policy/conflicts (no hook input, so the
 * row is `managerRow`). Project files come from the policy's project, else the git root of `cwd`. No policy = none.
 */
export function ownerConflicts(config: Config, cwd = process.cwd()): Conflict[] {
  if (!config.policy) return [];
  const snap = compileSnapshot(config);
  return findConflicts(snap, managerRow(snap), ruleFiles(config.policy.projectDir ?? gitRoot(cwd)));
}
