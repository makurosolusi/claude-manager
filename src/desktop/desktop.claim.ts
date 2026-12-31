import { CLAIM_MAX, CONSEQUENCES } from "./desktop.types.ts";

// The agent's word on what a press leads to: the end of a step, `as "send: arrow beside the message"`.

/** What is wrong with a claim that came with a call, in words for the agent; null when nothing is, also without one. */
export function badClaim(claim: unknown): string | null {
  if (claim === undefined) return null;
  const { leads, what } = (typeof claim === "object" && claim !== null ? claim : {}) as Record<string, unknown>;
  if (!(CONSEQUENCES as readonly unknown[]).includes(leads)) return `as: begin with one of ${CONSEQUENCES.join(", ")}.`;
  return typeof what === "string" && what.length <= CLAIM_MAX ? null : `as: at most ${CLAIM_MAX} characters.`;
}
