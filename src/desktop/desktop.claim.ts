import { CLAIM_MAX, CONSEQUENCES, type Claim, type Consequence } from "./desktop.types.ts";
import { tidy } from "./desktop.words.ts";

// The agent's word on what a press leads to: the end of a step, `as "send: arrow beside the message"`.

const FIRST_WORD = `as: begin with one of ${CONSEQUENCES.join(", ")}.`;
export const isConsequence = (v: unknown): v is Consequence => (CONSEQUENCES as readonly unknown[]).includes(v);

/** A claim as it is written: one of the words, then a colon and what it is. */
export function readClaim(text: string): Claim {
  const [, first = "", words = ""] = /^\s*(\p{L}+)(?:\s*:|\s|$)(.*)$/su.exec(text) ?? [];
  const leads = first.toLowerCase();
  if (!isConsequence(leads)) throw new Error(FIRST_WORD);
  // Whole characters only, counted as `badClaim` counts them.
  let what = "";
  for (const c of tidy(words)) {
    if (what.length + c.length > CLAIM_MAX) break;
    what += c;
  }
  return { leads, what };
}

/** What is wrong with a claim that came with a call, in words for the agent; null when nothing is, also without one. */
export function badClaim(claim: unknown): string | null {
  if (claim === undefined) return null;
  const { leads, what } = (typeof claim === "object" && claim !== null ? claim : {}) as Record<string, unknown>;
  if (!isConsequence(leads)) return FIRST_WORD;
  return typeof what === "string" && what.length <= CLAIM_MAX ? null : `as: at most ${CLAIM_MAX} characters.`;
}
