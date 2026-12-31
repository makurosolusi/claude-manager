// The Divisions pages' sentences built from data. Apart from divisions.view.ts, which the opening page imports.
import { DIV_SAY } from "./divisions.words.ts";

/** "1 agent", "6 agents". */
export const agentsText = (n: number): string => DIV_SAY().agentsCount(n);

/** Hint under a roster being picked: the hard limit at `max`, the token cost past `warn`, else null. */
export function rosterHint(n: number, limits: { warn: number; max: number }): string | null {
  if (n >= limits.max) return DIV_SAY().rosterMax(limits.max);
  if (n > limits.warn) return DIV_SAY().rosterWarn(n, limits.warn);
  return null;
}

/** Inline error of the name field, or null: required, and not the name of another division (Default included). */
export function nameError(name: string, others: readonly string[]): string | null {
  const n = name.trim();
  if (!n) return DIV_SAY().needName;
  return others.some((o) => o.trim().toLowerCase() === n.toLowerCase()) ? DIV_SAY().nameTaken(n) : null;
}
