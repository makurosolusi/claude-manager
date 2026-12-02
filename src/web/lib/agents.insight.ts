import { BUILTIN_AGENT_INFO } from "../../roles/roles.builtins.ts";
import type { AgentRow } from "../../server/agents.types.ts";
import { statusText } from "@/lib/agents.owner.ts";
import { fmtInt, fmtPct, fmtUsd } from "@/lib/format.ts";

/** Below this 30-day cost (list prices) a built-in agent is not worth a line. */
export const INSIGHT_MIN_USD = 10;
/** One agent must hold at least this share of its tab's cost. */
export const INSIGHT_MIN_SHARE = 0.5;
/** Agent the suggestion names, and the built-in it replaces for coding work. */
const CODER = "coder";
const GENERAL = "general-purpose";
/** The brain note the action adds after the owner confirms. */
export const PREFER_CODER_NOTE = "For coding work, prefer the coder agent over general-purpose.";

export interface Insight { text: string; /** Offer "Prefer coder for coding work". */ preferCoder: boolean }

/** The one fact worth knowing about the built-in agents' spend; null when no agent passes both thresholds. */
export function builtinInsight(items: readonly AgentRow[]): Insight | null {
  const builtins = items.filter((r) => r.kind === "external" && r.source === "builtin");
  const top = [...builtins].sort((a, b) => b.usage.cost_usd - a.usage.cost_usd)[0];
  const total = builtins.reduce((n, r) => n + r.usage.cost_usd, 0);
  if (!top || top.usage.cost_usd < INSIGHT_MIN_USD || top.usage.cost_usd / total < INSIGHT_MIN_SHARE) return null;
  const unpriced = builtins.reduce((n, r) => n + r.usage.unpriced, 0);
  const model = top.alias ? `It runs on ${top.alias}.`
    : `It runs on the session's model${BUILTIN_AGENT_INFO[top.name]?.managerRoute ? ", unless automatic routing in a manager session picks another" : ""}.`;
  const coder = items.find((r) => r.name === CODER);
  return {
    text: `${top.name} used ${fmtUsd(top.usage.cost_usd)} (est.) in 30 days, ${fmtPct(top.usage.cost_usd / total)} of built-in cost. ${model}${unpriced ? ` ${fmtInt(unpriced)} requests without a known price are left out.` : ""}`,
    preferCoder: top.name === GENERAL && !!coder && coder.kind !== "external" && statusText(coder).word === "Active",
  };
}
