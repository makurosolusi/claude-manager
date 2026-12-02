import type { AgentRow } from "../../server/agents.types.ts";
import { AgentStatus } from "@/components/agent.card.tsx";
import { CopyButton } from "@/components/agent.copy.tsx";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { CostCell } from "@/components/cost.cell.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { statusText } from "@/lib/agents.owner.ts";
import { plural } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { personaOf } from "../../roles/roles.persona.ts";

export const INSTALL_COMMAND = "claude-manager install";

/** Max (the manager) on the left, one summary line on the right: workers, how many are on, and the 30-day estimate. */
export function AgentsTeamHeader({ rows }: { rows: readonly AgentRow[] }) {
  const manager = rows.find((r) => r.name === "manager" && r.kind === "preset");
  const workers = rows.filter((r) => r !== manager);
  const active = workers.filter((r) => statusText(r).word === "Active").length;
  const cost = rows.reduce((a, r) => a + r.usage.cost_usd, 0);
  const unpriced = rows.reduce((a, r) => a + r.usage.unpriced, 0);
  const max = personaOf("manager", "preset");
  return (
    <section aria-label="Your team" className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-lg border bg-card p-4">
      <div className="flex min-w-0 items-center gap-3">
        <span className="shrink-0 rounded-full bg-muted p-1.5 max-sm:hidden"><AgentAvatar role="manager" manager size={96} decorative /></span>
        <span className="shrink-0 rounded-full bg-muted p-1.5 sm:hidden"><AgentAvatar role="manager" manager size={64} decorative /></span>
        <div className="flex min-w-0 flex-col gap-1.5">
          <p className="text-xs text-muted-foreground">Your manager</p>
          <p className="text-lg font-semibold">
            {manager ? <a href={hashHref("/agents/manager")} className="rounded-sm hover:underline max-sm:inline-flex max-sm:min-h-11 max-sm:min-w-11 max-sm:items-center">{max.nickname}</a> : max.nickname}
          </p>
          {manager ? <div><AgentStatus row={manager} /></div> : <div><ToneBadge tone="warning">Not installed</ToneBadge></div>}
        </div>
      </div>
      <p className="min-w-0 text-sm text-muted-foreground">
        {plural(workers.length, "worker")} · {active} active · est. <CostCell usd={cost} unpriced={unpriced} /> in 30 days
      </p>
    </section>
  );
}

/** Empty team: the manager's face and the command that installs the team. */
export function TeamEmpty() {
  return (
    <div className="flex flex-col items-center gap-3 p-6 text-center text-sm text-muted-foreground">
      <AgentAvatar role="manager" manager size={96} decorative />
      <p className="text-base font-semibold text-foreground">No agents yet</p>
      <div className="flex items-center gap-1">
        <code className="rounded-md bg-muted px-2 py-1 font-mono text-foreground">{INSTALL_COMMAND}</code>
        <CopyButton text={INSTALL_COMMAND} label="Copy install command" />
      </div>
    </div>
  );
}
