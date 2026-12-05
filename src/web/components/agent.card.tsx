import type { ReactNode } from "react";
import { ArrowUpCircle, Ban, CircleCheck, CircleHelp, GitPullRequestArrow, Plus, ShieldAlert } from "lucide-react";
import type { AgentRow } from "../../server/agents.types.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { AgentMenu, inPool, type MenuProps } from "@/components/agent.menu.tsx";
import { CostCell } from "@/components/cost.cell.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { sourceBadge, sourceKey } from "@/lib/agents.facets.ts";
import { answerText, deleteAnswer, editAnswer, modelText, ownerLabel, purposeText, statusText } from "@/lib/agents.owner.ts";
import { chainSegments, TIER_PINNED } from "@/lib/agents.table.ts";
import { cn } from "@/lib/cn.ts";
import { plural } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { personaFor } from "@/lib/workspace.persona.ts";

/** Owner badge: whose agent this is. */
export const OwnerBadge = ({ row }: { row: Parameters<typeof ownerLabel>[0] }) => <ToneBadge>{ownerLabel(row)}</ToneBadge>;

const STATUS = { Active: { tone: "success", icon: CircleCheck }, Off: { tone: "neutral", icon: Ban }, Unknown: { tone: "warning", icon: CircleHelp } } as const;

/** Active, Off or Unknown, in words and with an icon. */
export function AgentStatus({ row }: { row: Parameters<typeof statusText>[0] }) {
  const s = statusText(row);
  return <ToneBadge tone={STATUS[s.word].tone} icon={STATUS[s.word].icon}>{s.word}</ToneBadge>;
}

/** Name and value pairs of one agent, in plain words; shared by the compare view and the agent page. */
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

/** Badges for what changed: market update or revocation, your edits, upstream and default changes. */
export function ChangeBadges({ row, market }: { row: AgentRow; market: MenuProps["market"] }) {
  const m = market.get(row.name);
  return (
    <>
      {m?.update && <ToneBadge tone="info" icon={ArrowUpCircle}>Update v{m.latest}</ToneBadge>}
      {m?.revoked && <ToneBadge tone="danger" icon={ShieldAlert}>Revoked</ToneBadge>}
      {(m?.edited || (row.kind === "preset" && row.customized.length > 0)) && <ToneBadge>Edited by you</ToneBadge>}
      {row.default_changed && <ToneBadge tone="info">New default available</ToneBadge>}
      {row.upstream_changed && !row.upstream_gone && <ToneBadge tone="warning" icon={GitPullRequestArrow}>Upstream changed</ToneBadge>}
      {row.upstream_gone && <ToneBadge>Source removed</ToneBadge>}
    </>
  );
}

/** Short model text for a badge: "work · sonnet", "pinned opus" or "inherit". */
export const modelBadge = (r: Parameters<typeof chainSegments>[0]): string => {
  const s = chainSegments({ ...r, name: undefined });
  return s[0] === TIER_PINNED ? `pinned ${s[1]}` : s.slice(0, 2).join(" · ");
};

export interface AgentCardProps extends Omit<MenuProps, "here"> {
  /** Explicit divisions this agent is in, shown as chips that open the division. */
  divisions: readonly { id: string; name: string }[];
  /** Bulk selection; omitted where rows can't be selected. */
  selected?: boolean;
  onSelect?: (on: boolean) => void;
  /** The line from `routedText`, when routing changes this agent's model. */
  routed?: string | null;
  /** Name of the pool copy hired from this (external) agent, for the "Hired as" badge. */
  hiredAs?: string;
  /** Extra action in the footer (Hire on Available). */
  action?: ReactNode;
}

const CHIP = "relative z-10 inline-flex h-7 items-center gap-1 rounded-full border bg-card px-2.5 text-xs outline-hidden hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:h-11";

/**
 * One agent as a bot: big face, nickname and role, tagline, state, source, model, change badges and division chips.
 * The name's link covers the whole card; the checkbox, chips, "⋯" and the footer action sit above it, so no control is nested in a link.
 */
export function AgentCard({ row, write, ops, market, compare, divisions, selected, onSelect, routed, hiredAs, action }: AgentCardProps) {
  const persona = personaFor(row.name, row.kind);
  const off = statusText(row).word === "Off";
  const edit = editAnswer(row, write);
  const goodFor = persona.goodFor[0];
  const href = hashHref(`/agents/${encodeURIComponent(row.name)}`);
  const u = row.usage;
  const hired = sourceKey(row) === "market" || sourceKey(row) === "plugin";
  const face = (size: number, cls: string) => <span className={cn("shrink-0 items-center justify-center rounded-full bg-muted p-1.5", cls, off && "opacity-70 grayscale")}><AgentAvatar role={row.name} icon={row.icon} size={size} decorative /></span>;
  return (
    <article aria-label={persona.nickname} data-off={off ? "" : undefined} data-selected={selected ? "" : undefined}
      className={cn("relative flex min-w-0 flex-col gap-3 rounded-xl border bg-card p-4 transition-colors hover:border-ring/50 focus-within:border-ring/60", selected && "border-ring ring-2 ring-ring/30")}>
      <header className="flex items-start gap-3">
        {face(96, "hidden sm:flex")}{face(64, "flex sm:hidden")}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h3 className="flex min-w-0 flex-wrap items-baseline gap-x-2 text-lg leading-snug font-semibold break-words">
            <a href={href} className="rounded-sm outline-hidden after:absolute after:inset-0 after:rounded-xl after:content-[''] hover:underline focus-visible:underline max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">{persona.nickname}</a>
            {persona.nickname !== row.name && <code className="font-mono text-xs font-normal text-muted-foreground">{row.name}</code>}
          </h3>
          {row.kind === "preset" && persona.title && <p className="text-xs text-muted-foreground">{persona.title}</p>}
          <p className="line-clamp-2 text-sm break-words text-muted-foreground">{row.kind === "preset" ? persona.tagline : purposeText(row)}</p>
        </div>
        <div className="-mt-1 -mr-1 flex shrink-0 items-center gap-0.5">
          {onSelect && (
            <label className="relative z-10 flex size-8 cursor-pointer items-center justify-center rounded-md hover:bg-surface-hover max-sm:size-11">
              <input type="checkbox" className="size-4" checked={!!selected} onChange={(e) => onSelect(e.target.checked)} aria-label={`Select ${row.name}`} />
            </label>
          )}
          <AgentMenu row={row} write={write} ops={ops} market={market} compare={compare} />
        </div>
      </header>
      <div className="flex min-w-0 flex-wrap gap-1.5">
        <AgentStatus row={row} />
        <ToneBadge tone={hired ? "info" : "neutral"}>{sourceBadge(row)}</ToneBadge>
        <ToneBadge><span className="font-mono">{modelBadge(row)}</span></ToneBadge>
        {row.main_agent && row.kind !== "external" && <ToneBadge tone="info">Main agent</ToneBadge>}
        <ChangeBadges row={row} market={market} />
        {hiredAs && <ToneBadge tone="info">Hired as {hiredAs}</ToneBadge>}
      </div>
      {goodFor && <p className="text-[13px]"><span className="text-muted-foreground">Good for: </span>{goodFor}</p>}
      {inPool(row) && (divisions.length > 0 || write) && (
        <ul aria-label={`Divisions of ${row.name}`} className="flex min-w-0 flex-wrap gap-1.5">
          {divisions.map((d) => <li key={d.id}><a href={hashHref(`/divisions/${encodeURIComponent(d.id)}`)} className={CHIP}>{d.name}</a></li>)}
          {write && (
            <li><button type="button" className={cn(CHIP, "border-dashed text-muted-foreground")} onClick={() => ops.askDivisions([row.name])}>
              <Plus aria-hidden className="size-3" />{divisions.length ? "Division" : "Add to division"}<span className="sr-only"> for {row.name}</span>
            </button></li>
          )}
        </ul>
      )}
      {!edit.yes && row.kind === "external" && <p className="text-xs text-muted-foreground">Can't edit: {edit.why}.</p>}
      {routed && <p className="text-xs text-muted-foreground">{routed}</p>}
      <footer className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 border-t pt-3 text-xs text-muted-foreground">
        <span>Model: <span className="text-foreground">{modelText(row)}</span></span>
        <span>Last used: {u.last_ts ? <RelativeTime iso={u.last_ts} /> : "not in the last 30 days"}</span>
        <span>30 days: {u.requests ? <>{plural(u.requests, "request")}, est. <CostCell usd={u.cost_usd} unpriced={u.unpriced} /></> : "not used"}</span>
        {action && <span className="relative z-10 ml-auto">{action}</span>}
      </footer>
    </article>
  );
}
