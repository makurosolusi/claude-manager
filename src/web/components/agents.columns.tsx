import { Shuffle } from "lucide-react";
import type { AgentRow } from "../../server/agents.types.ts";
import { ToolsCell } from "@/components/agent.cells.tsx";
import { AgentNameCell } from "@/components/agent.name.cell.tsx";
import { CostCell } from "@/components/cost.cell.tsx";
import type { Column } from "@/components/data.table.tsx";
import { ModelChain } from "@/components/model.chain.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { TONE_CLASSES, type RoleMeta } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { purposeText } from "@/lib/agents.owner.ts";
import { chainText } from "@/lib/agents.table.ts";
import { fmtInt } from "@/lib/format.ts";
import { agentRerouteNote, rerouteColumnNote } from "@/lib/reroute.ts";
import type { Tiers } from "@/lib/model.tier.ts";
import { rowForAgent } from "@/lib/policy.use.ts";
import { CAP_PLAIN, DECISION_LABEL, handSet } from "@/lib/protection.text.ts";
import type { PolicyResponse } from "../../server/policy.types.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    agent: "Agent", description: "When to use", model: "Model", tools: "Tools", permission: "Set by hand", requests: "Requests", cost: "Cost", last: "Last used", rerouted: "Rerouted",
    requestsMonth: "Requests (30d)", costEst: "Cost (est.)",
  },
  {
    agent: "Agent", description: "Kapan dipakai", model: "Model", tools: "Tools", permission: "Diatur sendiri", requests: "Permintaan", cost: "Biaya", last: "Terakhir dipakai", rerouted: "Dialihkan",
    requestsMonth: "Permintaan (30 hr)", costEst: "Biaya (perkiraan)",
  },
);

/** Columns the View menu may hide (the Agent column always stays). */
export const AGENT_HIDEABLE = (["description", "model", "tools", "permission", "requests", "cost", "last", "rerouted"] as const)
  .map((id) => ({ id, get label() { return SAY()[id]; } }));

/** Rerouted share: muted tabular percentage behind a warning-toned picture; the title explains. */
function Rerouted({ row }: { row: AgentRow }) {
  const pct = row.usage.rerouted_pct;
  if (!pct) return <span className="text-fg-subtle">—</span>;
  return (
    <span title={agentRerouteNote(pct, row.usage.requests)} className="inline-flex items-center justify-end gap-1.5 text-muted-foreground tabular-nums">
      <Shuffle aria-hidden className={cn("size-3.5 shrink-0", TONE_CLASSES.warning.text)} />{`${Math.round(pct)}%`}
    </span>
  );
}

/** Model column: alias only below md; from md `[tier icon] alias  model-id`. */
function ModelCell({ row, tiers }: { row: AgentRow; tiers: Tiers | undefined }) {
  return (
    <span title={chainText(row)} className="block min-w-0">
      <ModelChain row={row} tiers={tiers} compact className="md:hidden" />
      <ModelChain row={row} tiers={tiers} tierIcon className="max-md:hidden" />
    </span>
  );
}

/** What the owner set by hand for this agent; "—" for nothing. */
function PermissionCell({ row, policy }: { row: AgentRow; policy: PolicyResponse | undefined }) {
  const pr = rowForAgent(policy?.rows, row);
  const cells = pr ? handSet([pr]) : [];
  if (!cells.length) return <span className="text-fg-subtle">—</span>;
  return <span className="line-clamp-2 whitespace-normal text-[13px] text-muted-foreground">{cells.map((c) => `${CAP_PLAIN[c.cap]}: ${DECISION_LABEL[c.decision]}`).join(" · ")}</span>;
}

/** Agents table columns. Column visibility is tuned so the table fits without scrolling: md-lg shows Agent (description inline), Model, Requests and Cost; lg-2xl adds When to use and Last used; 2xl adds Tools, Permission and Rerouted. `rerouted` adds the Rerouted column (only when some agent was rerouted); `showMain` adds the Main chip (off when grouped by level); `policy` fills the Set by hand column. */
export function agentColumns(roles: readonly RoleMeta[] | undefined, tiers: Tiers | undefined, rerouted: boolean, showMain: boolean, policy?: PolicyResponse): Column<AgentRow>[] {
  const t = SAY();
  const cols: Column<AgentRow>[] = [
    {
      id: "agent", header: t.agent, primary: true, sortKey: "name", width: "w-56 max-w-56",
      cell: (r) => (
        <span className="block min-w-0">
          <AgentNameCell row={r} roles={roles} showMain={showMain} />
          <span className="mt-0.5 line-clamp-1 whitespace-normal text-xs text-muted-foreground lg:hidden">{purposeText(r)}</span>
        </span>
      ),
    },
    { id: "description", header: t.description, fill: true, hideBelow: "lg", width: "min-w-48", cell: (r) => <span title={purposeText(r)} className="line-clamp-2 whitespace-normal text-[13px] text-muted-foreground">{purposeText(r)}</span> },
    { id: "model", header: t.model, width: "w-24 md:w-52 2xl:w-72", cell: (r) => <ModelCell row={r} tiers={tiers} /> },
    { id: "tools", header: t.tools, hideBelow: "2xl", width: "w-40", cell: (r) => <ToolsCell row={r} /> },
    { id: "permission", header: t.permission, hideBelow: "2xl", width: "w-56", cell: (r) => <PermissionCell row={r} policy={policy} /> },
    { id: "requests", header: t.requestsMonth, align: "right", sortKey: "requests", hideBelow: "sm", width: "w-24", cell: (r) => fmtInt(r.usage.requests) },
    { id: "cost", header: t.costEst, align: "right", sortKey: "cost", hideBelow: "md", width: "w-24", cell: (r) => <CostCell usd={r.usage.cost_usd} unpriced={r.usage.unpriced} /> },
    { id: "last", header: t.last, align: "right", sortKey: "last", hideBelow: "lg", width: "w-20", cell: (r) => <RelativeTime iso={r.usage.last_ts} /> },
  ];
  if (rerouted) cols.push({ id: "rerouted", header: <span title={rerouteColumnNote()}>{t.rerouted}</span>, align: "right", hideBelow: "2xl", width: "w-20", cell: (r) => <Rerouted row={r} /> });
  return cols;
}
