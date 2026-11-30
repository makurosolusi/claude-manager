import type { Config } from "../config/config.store.ts";
import type { Conflict } from "../policy/policy.conflicts.ts";
import { ownerConflicts } from "../policy/policy.conflicts.owner.ts";
import type { DoctorCheck } from "./doctor.types.ts";

const CELL: Record<Conflict["cell"], string> = { allow: "Allow", ask: "Ask", deny: "Block", default: "Default" };
const FIX = "Fix: edit the line (the steward can do it) or change the matrix cell";

/** "Rules vs matrix": one warn per CLAUDE.md line that contradicts the manager's row; a browser rule is informational. */
export function checkRules(config: Config, conflicts: Conflict[] = ownerConflicts(config)): DoctorCheck[] {
  if (!config.policy) return [{ ok: true, label: "no policy set up, nothing to compare" }];
  if (!conflicts.length) return [{ ok: true, label: "your CLAUDE.md files agree with the matrix" }];
  return conflicts.map((c) => {
    const says = `${c.file}:${c.line} says '${c.quote}'; the matrix gives the manager ${c.cap}: ${CELL[c.cell]}`;
    return c.info ? { ok: true, label: `${says} (for your information)` } : { ok: "warn", label: `${says}. ${FIX}` };
  });
}
