import { useState } from "react";
import { Ban, Check, CircleHelp, Minus } from "lucide-react";
import type { AgentDetail } from "../../server/agents.types.ts";
import { OutsideAccess } from "@/components/agent.outside.tsx";
import { Panel } from "@/components/panel.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { outsideView } from "@/lib/agent.outside.ts";
import type { ToneKey } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { CAP_NOUN, DECISION_LABEL } from "@/lib/policy.matrix.ts";
import { usePolicy, rowForAgent } from "@/lib/policy.use.ts";
import { usePrivacy } from "@/lib/privacy.ts";
import { CAPABILITIES } from "../../policy/policy.presets.ts";
import type { Decision } from "../../server/policy.types.ts";

const DECISION_VIEW: Record<Decision, { tone: ToneKey; icon: typeof Check }> = {
  allow: { tone: "success", icon: Check }, ask: { tone: "warning", icon: CircleHelp }, deny: { tone: "danger", icon: Ban }, default: { tone: "neutral", icon: Minus },
};
/** Says what Disable is about, so it is not read as a permission. */
export const AGENT_STATE_NOTE = "Disable turns the agent itself off. The permissions below are separate.";

/** "Agent: Enabled | Disabled", worded apart from the permissions so Disable is read as being about the agent. */
export function AgentStateLine({ status }: { status: AgentDetail["status"] }) {
  return <p className="text-[13px]"><span className="text-muted-foreground">Agent: </span><span className="font-medium">{status === "disabled" ? "Disabled" : "Enabled"}</span><span className="mt-0.5 block text-xs text-muted-foreground">{AGENT_STATE_NOTE}</span></p>;
}

/** Link to the matrix, a full-height target on phones. */
export const EditInPolicy = () => <a href="#/policy" className="inline-flex items-center text-xs underline-offset-2 hover:underline max-sm:min-h-11">Edit in policy</a>;

interface Props {
  agent: Pick<AgentDetail, "name" | "kind" | "status">;
  tick: number;
  /** Owner may write (not read-only); the outside-access controls need it. */
  canWrite: boolean;
}

/** Whether the agent is on, the permission cells that apply to it (its own policy row, or the unknown row for externals; overrides are marked "edited"), and its access outside the project. */
export function PermissionsPanel({ agent, tick, canWrite }: Props) {
  const [own, setOwn] = useState(0); // bumped after an outside-access write so the card refetches
  const { data } = usePolicy(tick + own);
  const privacy = usePrivacy(tick);
  const row = rowForAgent(data?.rows, agent);
  if (!data || !row) return null;
  const off = data.status !== "enforced";
  const outside = outsideView(data, agent);
  return (
    <Panel title="Permissions" action={<EditInPolicy />}>
      {agent.kind !== "external" && <AgentStateLine status={agent.status} />}
      {off && <p className="text-xs text-muted-foreground">Policy is not enforced, so workers ask for every tool. Cells below apply once it is.</p>}
      {agent.kind === "external" && <p className="text-sm text-muted-foreground">Uses the unknown row</p>}
      <ul className="flex flex-wrap gap-1.5">
        {CAPABILITIES.map((c) => {
          const cell = row.cells[c], v = DECISION_VIEW[cell.decision];
          return <li key={c}><ToneBadge tone={v.tone} icon={v.icon} className={cn(off && "opacity-60")}>{`${CAP_NOUN[c]}: ${DECISION_LABEL[cell.decision]}${cell.source === "override" ? " · edited" : ""}`}</ToneBadge></li>;
        })}
      </ul>
      {outside && <OutsideAccess view={outside} etag={data.etag} canWrite={canWrite} canApply={data.can_apply} privacy={privacy !== false} onChanged={() => setOwn((n) => n + 1)} />}
    </Panel>
  );
}
