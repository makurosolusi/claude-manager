import { budgetWarning } from "../brain/brain.inject.ts";
import { listBrains, readBrain } from "../brain/brain.store.ts";
import type { BrainView } from "../brain/brain.types.ts";
import { type DoctorCheck, fixRun } from "./doctor.types.ts";

/** Seams for tests. */
export interface BrainCheckDeps {
  keys?: () => string[];
  read?: (key: string) => BrainView;
  warning?: (view: BrainView) => string | null;
}

/** The Brain section of `doctor`: one warn per project whose notes no longer fit the start-of-session budget (never a FAIL). */
export function checkBrain(deps: BrainCheckDeps = {}): DoctorCheck[] {
  try {
    const read = deps.read ?? readBrain;
    const warning = deps.warning ?? budgetWarning;
    const warns = (deps.keys ?? (() => listBrains().map((b) => b.key)))().flatMap((key) => {
      const w = warning(read(key));
      return w ? [{ ok: "warn" as const, label: `${w} ${fixRun("claude-manager brain list --project <dir>")}` }] : [];
    });
    return warns.length ? warns : [{ ok: true, label: "brain: every project's notes fit the start-of-session budget" }];
  } catch (err) {
    return [{ ok: "warn", label: `brain: could not check the budget: ${err instanceof Error ? err.message : String(err)}. ${fixRun("claude-manager brain list")}` }];
  }
}
