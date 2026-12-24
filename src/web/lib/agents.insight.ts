import { BUILTIN_AGENT_INFO } from "../../roles/roles.builtins.ts";
import type { AgentRow } from "../../server/agents.types.ts";
import { statusText } from "@/lib/agents.owner.ts";
import { fmtInt, fmtPct, fmtUsd } from "@/lib/format.ts";
import { words } from "../../lang/lang.ts";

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

const SAY = words(
  {
    runsOn: (alias: string) => `It runs on ${alias}.`,
    runsSession: (routed: boolean) => `It runs on the session's model${routed ? ", unless automatic routing in a manager session picks another" : ""}.`,
    spent: (name: string, usd: string, share: string) => `${name} used ${usd} (est.) in 30 days, ${share} of built-in cost.`,
    unpriced: (n: string) => ` ${n} requests without a known price are left out.`,
  },
  {
    runsOn: (alias) => `Ia memakai ${alias}.`,
    runsSession: (routed) => `Ia memakai model sesi${routed ? ", kecuali pengalihan otomatis di sesi manager memilih model lain" : ""}.`,
    spent: (name, usd, share) => `${name} menghabiskan ${usd} (perkiraan) dalam 30 hari, ${share} dari biaya agent bawaan.`,
    unpriced: (n) => ` ${n} permintaan tanpa harga yang diketahui tidak dihitung.`,
  },
);

/** The one fact worth knowing about the built-in agents' spend; null when no agent passes both thresholds. */
export function builtinInsight(items: readonly AgentRow[]): Insight | null {
  const builtins = items.filter((r) => r.kind === "external" && r.source === "builtin");
  const top = [...builtins].sort((a, b) => b.usage.cost_usd - a.usage.cost_usd)[0];
  const total = builtins.reduce((n, r) => n + r.usage.cost_usd, 0);
  if (!top || top.usage.cost_usd < INSIGHT_MIN_USD || top.usage.cost_usd / total < INSIGHT_MIN_SHARE) return null;
  const unpriced = builtins.reduce((n, r) => n + r.usage.unpriced, 0);
  const t = SAY();
  const model = top.alias ? t.runsOn(top.alias) : t.runsSession(!!BUILTIN_AGENT_INFO[top.name]?.managerRoute);
  const coder = items.find((r) => r.name === CODER);
  return {
    text: `${t.spent(top.name, fmtUsd(top.usage.cost_usd), fmtPct(top.usage.cost_usd / total))} ${model}${unpriced ? t.unpriced(fmtInt(unpriced)) : ""}`,
    preferCoder: top.name === GENERAL && !!coder && coder.kind !== "external" && statusText(coder).word === "Active",
  };
}
