import { Ban, Check, CircleHelp, Minus, ShieldCheck } from "lucide-react";
import type { AgentDetail } from "../../server/agents.types.ts";
import { Panel } from "@/components/panel.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import type { ToneKey } from "@/lib/color.tokens.ts";
import { usePolicy, rowForAgent } from "@/lib/policy.use.ts";
import { CAP_PLAIN, DECISION_LABEL, handSet } from "@/lib/protection.text.ts";
import { settingsHref } from "@/lib/settings.routes.ts";
import type { Decision, PolicyRow } from "../../server/policy.types.ts";
import { words } from "../../lang/lang.ts";

const DECISION_VIEW: Record<Decision, { tone: ToneKey; icon: typeof Check }> = {
  allow: { tone: "success", icon: Check }, ask: { tone: "warning", icon: CircleHelp }, deny: { tone: "danger", icon: Ban }, default: { tone: "neutral", icon: Minus },
};

const SAY = words(
  { change: "Change", title: "Set by hand", shared: "Set for every agent without its own choices." },
  { change: "Ubah", title: "Diatur sendiri", shared: "Berlaku untuk semua agent yang tidak punya pilihan sendiri." },
);

/** Link to the cells, a full-height target on phones. */
export const EditProtection = () => <a href={settingsHref("protection", { view: "advanced" })} className="inline-flex items-center text-xs underline-offset-2 hover:underline max-sm:min-h-11">{SAY().change}</a>;

/** The cells the owner set by hand for an agent; nothing when there are none. */
export function HandSetCells({ row, agent }: { row: PolicyRow | undefined; agent: string }) {
  const cells = row ? handSet([row]) : [];
  if (!cells.length) return null;
  return (
    <Panel icon={ShieldCheck} title={SAY().title}action={<EditProtection />}>
      {row!.row !== agent && <p className="text-sm text-muted-foreground">{SAY().shared}</p>}
      <ul className="flex flex-wrap gap-1.5">
        {cells.map((c) => <li key={c.cap}><ToneBadge {...DECISION_VIEW[c.decision]}>{`${CAP_PLAIN[c.cap]}: ${DECISION_LABEL[c.decision]}`}</ToneBadge></li>)}
      </ul>
    </Panel>
  );
}

/** `HandSetCells` of one agent, from the policy. */
export function PermissionsPanel({ agent, tick }: { agent: Pick<AgentDetail, "name" | "kind">; tick: number }) {
  return <HandSetCells row={rowForAgent(usePolicy(tick).data?.rows, agent)} agent={agent.name} />;
}
