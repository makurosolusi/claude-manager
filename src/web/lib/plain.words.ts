import type { ManagerRecord } from "../../host/host.types.ts";
import type { Tier } from "./model.tier.ts";

// Jargon the owner should never have to decode (`think · opus`, `inherit`, host status `waiting`), in plain words. UI only.

/** Each model tier as people say it. */
export const TIER_WORDS: Readonly<Record<Tier, string>> = { think: "Strongest model", work: "Everyday model", basic: "Fast model" };

/** An agent's model in words: a pinned model by name, a tier by what it means, nothing set = the session's model. */
export function modelWords(m: { tier?: string | null; model?: string | null }): string {
  const model = m.model && m.model !== "inherit" ? m.model : null;
  if (model) return `Always ${model}`;
  return m.tier && Object.hasOwn(TIER_WORDS, m.tier) ? TIER_WORDS[m.tier as Tier] : "Same model as the session";
}

/** A raw host status as the word the Managers page uses for it (prefer `managerStatus` when the whole record is at hand). */
export const HOST_STATUS_WORDS: Readonly<Record<ManagerRecord["status"], string>> = {
  starting: "Starting", working: "Working", needs_you: "Needs you", waiting: "Idle", stuck: "Stuck", suspended: "Sleeping", exited: "Ended",
};
