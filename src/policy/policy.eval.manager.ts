import { CAP_NOUN } from "./policy.sleep.ts";
import type { Capability, PolicyResult, PolicySnapshot } from "./policy.types.ts";

// A worker's Ask rewritten as a deny that sends it to its manager (split from policy.eval.ts for file size).

/** Rule name for a worker read/edit outside the project. */
export const OUTSIDE_RULE = "outside-project";
/** Rule prefix for a worker call the owner's order in its session allowed (`order-worker:<cap>`). */
export const ORDER_WORKER_PREFIX = "order-worker:";

/** A worker's Ask as a deny that sends it to its manager: a hook "ask" would prompt the owner and skip the manager. */
export function toManager(row: string, cap: Capability, rule: string, snap: PolicySnapshot): PolicyResult {
  const noun = CAP_NOUN[cap].toLowerCase();
  if (rule === OUTSIDE_RULE) {
    const reason = `claude-manager: ${row} may not use ${cap} on this path: it is outside the project; report to your manager the exact path ` +
      "and why. Never ask the owner. Your manager will do it or take it to the owner.";
    return { decision: "deny", row, cap, rule: `to-manager:${rule}`, reason };
  }
  const next = snap.delegate.caps.includes(cap) ? `Your manager can grant it: grant_worker agentType=${row} caps=[${cap}], or \`claude-manager grant ${row} ${cap} --reason "why this worker needs it" --risk medium --reversible no\`.`
    : `Only the owner can allow ${noun}. Your manager will run it or take it to the owner.`;
  const reason = `claude-manager: ${row} needs its manager's OK for ${noun}. Stop this step. Report to your manager the exact command and why. ` +
    `Never ask the owner, and don't retry until your manager says it is granted. ${next}`;
  return { decision: "deny", row, cap, rule: `to-manager:${rule}`, reason };
}
