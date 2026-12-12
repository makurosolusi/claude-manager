import { readGlobal } from "../brain/brain.global.store.ts";
import { brainWarnings, globalPinnedWarning } from "../brain/brain.health.ts";
import { listBrains, readBrain } from "../brain/brain.store.ts";
import type { BrainView } from "../brain/brain.types.ts";
import { type DoctorCheck, fixRun } from "./doctor.types.ts";

/** Seams for tests. */
export interface BrainCheckDeps {
  keys?: () => string[];
  read?: (key: string) => BrainView;
  warnings?: (view: BrainView) => string[];
  /** The global pinned-overflow line; null when fine. */
  globalWarning?: () => string | null;
}

/** The Brain section of `doctor`: a warn for pinned notes over budget, more than 10 stale notes and contradicting notes (never a FAIL). Notes that merely don't fit the budget are not a warning: they stay searchable. */
export function checkBrain(deps: BrainCheckDeps = {}): DoctorCheck[] {
  try {
    const read = deps.read ?? readBrain;
    const warnings = deps.warnings ?? brainWarnings;
    const global = (deps.globalWarning ?? (() => globalPinnedWarning(readGlobal().brain)))();
    const lines = [...(global ? [global] : []), ...(deps.keys ?? (() => listBrains().map((b) => b.key)))().flatMap((key) => warnings(read(key)))];
    const warns = lines.map((w) => ({ ok: "warn" as const, label: `${w} ${fixRun("claude-manager brain list --project <dir>")}` }));
    return warns.length ? warns : [{ ok: true, label: "brain: no stale or contradicting notes, pinned notes fit" }];
  } catch (err) {
    return [{ ok: "warn", label: `brain: could not check the notes: ${err instanceof Error ? err.message : String(err)}. ${fixRun("claude-manager brain list")}` }];
  }
}
