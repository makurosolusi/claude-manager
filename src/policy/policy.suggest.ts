import type { Config } from "../config/config.store.ts";
import type { BlockCount } from "../db/policy.repository.ts";
import { riskOf } from "./policy.request.ts";
import { isCapability } from "./policy.presets.ts";
import { cellValue } from "./policy.service.ts";
import type { Capability, Decision, PolicyRequest } from "./policy.types.ts";

// Policy suggestions: which cells the owner keeps hitting, as one smallest-step change each. Pure; the API owns the data.

const DAY_MS = 86_400_000;
export const SUGGEST_WINDOW_DAYS = 7;
/** Blocks this recent count twice (the base count plus this bonus each). */
export const SUGGEST_RECENT_DAYS = 1;
export const SUGGEST_RECENT_BONUS = 1;
/** An ask was answered by someone; it weighs less than a block that stopped the work. */
export const SUGGEST_ASK_WEIGHT = 0.25;
export const SUGGEST_MAX = 5;
/** A request denied this recently keeps its cell out of the list. */
export const SUGGEST_DENIED_QUIET_MS = DAY_MS;

export interface Suggestion {
  row: string;
  cap: Capability;
  from: Decision;
  to: Decision;
  blocked: number;
  asked: number;
  lastAt: string;
  risk: "low" | "medium" | "high";
  reason: string;
}

/** The request reason, also used when a suggestion is filed. */
export const suggestReason = (n: number) => `Suggested from ${n} blocks in ${SUGGEST_WINDOW_DAYS} days`;

/** The smallest step that unblocks: ask → allow, deny → ask. Allow and default have none. */
export const nextStep = (from: Decision): Decision | undefined => (from === "ask" ? "allow" : from === "deny" ? "ask" : undefined);

const score = (c: BlockCount) => c.denied + SUGGEST_ASK_WEIGHT * c.asked + SUGGEST_RECENT_BONUS * c.recent;

/** Window start (ISO) for `blockCounts`. */
export const windowStart = (now: Date) => new Date(now.getTime() - SUGGEST_WINDOW_DAYS * DAY_MS).toISOString();
/** Recent-weight start (ISO) for `blockCounts`. */
export const recentStart = (now: Date) => new Date(now.getTime() - SUGGEST_RECENT_DAYS * DAY_MS).toISOString();

/**
 * Top SUGGEST_MAX cells by weighted blocks, each with its next step; any row and capability. Left out: cells with no
 * step (already allow, or default), cells `hidden` says (the owner dismissed them), and cells with a pending request or
 * one denied within SUGGEST_DENIED_QUIET_MS. Left out before the top is picked, so a dismissal lets the next one in.
 * Empty when no policy is active.
 */
export function suggest(
  counts: BlockCount[], config: Config, requests: PolicyRequest[], now: Date, hidden: (row: string, cap: Capability) => boolean = () => false,
  skipped: readonly string[] = [],
):Suggestion[] {
  if (!config.policy?.enabled) return [];
  const quietFrom = now.getTime() - SUGGEST_DENIED_QUIET_MS;
  const covered = (row: string, cap: string) =>
    requests.some((r) => r.changes.some((c) => c.row === row && c.capability === cap) &&
      (r.status === "pending" || (r.status === "denied" && Date.parse(r.answeredAt ?? r.createdAt) >= quietFrom)));
  const out: Array<Suggestion & { score: number }> = [];
  for (const c of counts) {
    if (!isCapability(c.cap) || covered(c.role, c.cap) || hidden(c.role, c.cap)) continue;
    const from = cellValue(config, c.role, c.cap, skipped);
    const to = from && nextStep(from);
    if (!from || !to) continue;
    const blocked = c.denied;
    out.push({
      row: c.role, cap: c.cap, from, to, blocked, asked: c.asked, lastAt: c.lastAt,
      risk: riskOf({ capability: c.cap, decision: to }), reason: suggestReason(blocked + c.asked), score: score(c),
    });
  }
  return out
    .sort((a, b) => b.score - a.score || b.lastAt.localeCompare(a.lastAt) || `${a.row}.${a.cap}`.localeCompare(`${b.row}.${b.cap}`))
    .slice(0, SUGGEST_MAX)
    .map(({ score: _s, ...item }) => item);
}
