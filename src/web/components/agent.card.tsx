import type { ReactNode } from "react";
import { Ban, CircleCheck, CircleHelp, GitCompareArrows } from "lucide-react";
import type { AgentRow } from "../../server/agents.types.ts";
import { AgentActions } from "@/components/agent.actions.tsx";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { UsedBy, type UsesState } from "@/components/agent.usedby.tsx";
import { CostCell } from "@/components/cost.cell.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import type { Notice } from "@/lib/agent.write.ts";
import { answerText, deleteAnswer, editAnswer, modelText, ownerLabel, ownerLink, purposeText, statusText } from "@/lib/agents.owner.ts";
import { cn } from "@/lib/cn.ts";
import { plural } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";

/** Owner badge: whose agent this is. */
export const OwnerBadge = ({ row }: { row: Parameters<typeof ownerLabel>[0] }) => <ToneBadge>{ownerLabel(row)}</ToneBadge>;

const STATUS = { Active: { tone: "success", icon: CircleCheck }, Off: { tone: "neutral", icon: Ban }, Unknown: { tone: "warning", icon: CircleHelp } } as const;

/** Active, Off or Unknown, in words and with an icon. */
export function AgentStatus({ row }: { row: Parameters<typeof statusText>[0] }) {
  const s = statusText(row);
  return <ToneBadge tone={STATUS[s.word].tone} icon={STATUS[s.word].icon}>{s.word}</ToneBadge>;
}

/** Name and value pairs of one agent, in plain words; shared by the card, the compare view and the agent page. */
export function agentFacts(row: AgentRow, write: boolean): [string, ReactNode][] {
  const why = statusText(row).why;
  return [
    ["Model", modelText(row)],
    ...(why ? [["Status", `${statusText(row).word}, ${why}.`] as [string, ReactNode]] : []),
    ["Edit", answerText(editAnswer(row, write))],
    ["Delete", answerText(deleteAnswer(row, write))],
    ...(row.origin ? [["File", <code className="font-mono text-xs break-all">{row.origin.path}</code>] as [string, ReactNode]] : []),
    ["30 days", row.usage.requests ? <>{plural(row.usage.requests, "request")}, est. <CostCell usd={row.usage.cost_usd} unpriced={row.usage.unpriced} /></> : "Not used"],
    ["Last used", row.usage.last_ts ? <RelativeTime iso={row.usage.last_ts} /> : "Not in the last 30 days"],
  ];
}

/** Definition list of facts. */
export function FactList({ facts }: { facts: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-[13px]">
      {facts.map(([k, v]) => <div key={k} className="contents"><dt className="text-muted-foreground">{k}</dt><dd className="min-w-0 break-words">{v}</dd></div>)}
    </dl>
  );
}

export interface AgentCardProps {
  row: AgentRow;
  etag: string;
  write: boolean;
  uses: UsesState;
  compared: boolean;
  compareFull: boolean;
  onCompare: () => void;
  onNotice: (n: Notice) => void;
  onReload: () => void;
  /** The line from `routedText`, when routing changes this agent's model. */
  routed?: string | null;
}

/** One agent: whose it is, what it is for, its state, what can be changed and who used it. */
export function AgentCard({ row, etag, write, uses, compared, compareFull, onCompare, onNotice, onReload, routed }: AgentCardProps) {
  const link = ownerLink(row);
  const blocked = compareFull && !compared;
  return (
    <article aria-label={row.name} className="flex min-w-0 flex-col gap-3 rounded-lg border bg-card p-4">
      <header className="flex items-start gap-3">
        <AgentAvatar role={row.name} size={32} decorative />
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <h3 className="min-w-0 text-sm font-semibold break-words">
            <a href={hashHref(`/agents/${encodeURIComponent(row.name)}`)} className="rounded-sm outline-hidden hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">{row.name}</a>
          </h3>
          <div className="flex min-w-0 flex-wrap gap-1.5"><OwnerBadge row={row} /><AgentStatus row={row} />{row.main_agent && row.kind !== "external" && <ToneBadge tone="info">Main agent</ToneBadge>}</div>
        </div>
      </header>
      <p className="text-sm break-words text-muted-foreground">{purposeText(row)}</p>
      <FactList facts={[...agentFacts(row, write), ["Used by", <UsedBy uses={uses} requests={row.usage.requests} />]]} />
      {routed && <p className="text-xs text-muted-foreground">{routed}</p>}
      <div className="mt-auto flex flex-wrap gap-2 pt-1">
        {write && row.kind !== "external" && <AgentActions agent={{ ...row, etag }} onNotice={onNotice} onReload={onReload} />}
        {link && <a href={link.href} className={cn(buttonVariants({ variant: "outline", size: "sm" }), "max-sm:min-h-11")}>{link.label}</a>}
        <Button size="sm" variant="ghost" aria-pressed={compared} disabled={blocked} title={blocked ? "Three agents are already being compared" : undefined} onClick={onCompare}>
          <GitCompareArrows aria-hidden />{compared ? "Remove from compare" : "Compare"}<span className="sr-only"> {row.name}</span>
        </Button>
        {blocked && <span className="sr-only">Three agents are already being compared.</span>}
      </div>
    </article>
  );
}
