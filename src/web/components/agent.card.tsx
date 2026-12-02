import type { ReactNode } from "react";
import { Ban, CircleCheck, CircleHelp, Ellipsis, GitCompareArrows } from "lucide-react";
import type { AgentRow } from "../../server/agents.types.ts";
import { AgentActions } from "@/components/agent.actions.tsx";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { CostCell } from "@/components/cost.cell.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import type { Notice } from "@/lib/agent.write.ts";
import { answerText, deleteAnswer, editAnswer, hiredLabel, modelText, ownerLabel, ownerLink, purposeText, statusText } from "@/lib/agents.owner.ts";
import { cn } from "@/lib/cn.ts";
import { plural } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { personaOf } from "../../roles/roles.persona.ts";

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
  compared: boolean;
  compareFull: boolean;
  onCompare: () => void;
  onNotice: (n: Notice) => void;
  onReload: () => void;
  /** The line from `routedText`, when routing changes this agent's model. */
  routed?: string | null;
  /** Name of the pool copy hired from this (external) agent, for the "Hired as" badge. */
  hiredAs?: string;
  /** Display names of the divisions this pool agent is in. */
  divisions?: readonly string[];
}

const MENU_ITEM = "flex min-h-11 w-full items-center gap-2 px-3 py-2 text-left text-sm outline-hidden hover:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-60 sm:min-h-9";
const FOCUS = "rounded-sm outline-hidden hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

/** The three facts a card shows: model, last use and 30-day cost; the rest lives on the agent page. */
function CardFacts({ row }: { row: AgentRow }) {
  const u = row.usage;
  return (
    <FactList facts={[
      ["Model", modelText(row)],
      ["Last used", u.last_ts ? <RelativeTime iso={u.last_ts} /> : "Not in the last 30 days"],
      ["30 days", u.requests ? <>{plural(u.requests, "request")}, est. <CostCell usd={u.cost_usd} unpriced={u.unpriced} /></> : "Not used"],
    ]} />
  );
}

/** One agent as a bot: face, nickname, role, state, ownership, three facts and its actions. On phones it is a row with a 64 px face. */
export function AgentCard({ row, etag, write, compared, compareFull, onCompare, onNotice, onReload, routed, hiredAs, divisions }: AgentCardProps) {
  const link = ownerLink(row);
  const hired = hiredLabel(row);
  const blocked = compareFull && !compared;
  const persona = personaOf(row.name, row.kind);
  const off = statusText(row).word === "Off";
  const edit = editAnswer(row, write);
  const goodFor = persona.goodFor[0];
  const href = hashHref(`/agents/${encodeURIComponent(row.name)}`);
  const face = (size: number, cls: string) => <span className={cn("shrink-0 items-center justify-center rounded-full bg-muted p-1.5", cls, off && "opacity-70 grayscale")}><AgentAvatar role={row.name} icon={row.icon} size={size} decorative /></span>;
  return (
    <article aria-label={persona.nickname} data-off={off ? "" : undefined} className="flex min-w-0 flex-col gap-3 rounded-lg border bg-card p-4">
      <header className="flex items-start gap-3">
        {face(96, "hidden sm:flex")}{face(64, "flex sm:hidden")}
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <h3 className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-lg font-semibold break-words">
            <a href={href} className={cn(FOCUS, "max-sm:inline-flex max-sm:min-h-11 max-sm:items-center")}>{persona.nickname}</a>
            {persona.nickname !== row.name && <code className="font-mono text-xs font-normal text-muted-foreground">{row.name}</code>}
          </h3>
          <div className="flex min-w-0 flex-wrap gap-1.5">
            <AgentStatus row={row} />
            {row.main_agent && row.kind !== "external" && <ToneBadge tone="info">Main agent</ToneBadge>}
          </div>
          <p className="text-sm break-words text-muted-foreground">{row.kind === "preset" ? persona.tagline : purposeText(row)}</p>
        </div>
      </header>
      {goodFor && <p className="text-[13px]"><span className="text-muted-foreground">Good for: </span>{goodFor}</p>}
      <CardFacts row={row} />
      <div className="flex min-w-0 flex-wrap gap-1.5">
        <OwnerBadge row={row} />
        {row.kind === "preset" && row.customized.length > 0 && <ToneBadge>Edited by you</ToneBadge>}
        {row.default_changed && <ToneBadge tone="info">New default available</ToneBadge>}
        {hired && <ToneBadge tone="info">{hired}</ToneBadge>}
        {row.upstream_changed && <ToneBadge tone="warning">Upstream changed</ToneBadge>}
        {row.upstream_gone && <ToneBadge>Source removed</ToneBadge>}
        {hiredAs && <ToneBadge tone="info">Hired as {hiredAs}</ToneBadge>}
      </div>
      {divisions && divisions.length > 0 && <p className="text-xs text-muted-foreground">In divisions: {divisions.join(", ")}</p>}
      {!edit.yes && <p className="text-xs text-muted-foreground">Can't edit: {edit.why}.</p>}
      {routed && <p className="text-xs text-muted-foreground">{routed}</p>}
      <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
        <a href={href} className={cn(buttonVariants({ size: "sm" }), "max-sm:min-h-11")}>Open<span className="sr-only"> {row.name}</span></a>
        {write && row.kind !== "external" && <AgentActions agent={{ ...row, etag }} onNotice={onNotice} onReload={onReload} />}
        <div className="ml-auto">
          <Popover label={`Actions for ${row.name}`} align="end" trigger={(t) => (
            <Button size="icon-sm" variant="ghost" aria-label={`More actions for ${row.name}`} className="max-sm:size-11" {...t}><Ellipsis aria-hidden /></Button>
          )}>
            <div role="menu" className="flex w-60 flex-col py-1">
              {link && <a role="menuitem" href={link.href} className={MENU_ITEM}>{link.label}</a>}
              <button type="button" role="menuitem" className={MENU_ITEM} aria-pressed={compared} disabled={blocked} title={blocked ? "Three agents are already being compared" : undefined}
                onClick={(e) => { (e.currentTarget.closest("[popover]") as HTMLElement | null)?.hidePopover?.(); onCompare(); }}>
                <GitCompareArrows aria-hidden className="size-4" />{compared ? "Remove from compare" : "Compare"}<span className="sr-only"> {row.name}</span>
              </button>
            </div>
          </Popover>
        </div>
        {blocked && <span className="sr-only">Three agents are already being compared.</span>}
      </div>
    </article>
  );
}
