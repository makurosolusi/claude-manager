import { Users } from "lucide-react";
import type { TeamSpend, TeamSpendResponse } from "../../server/team.spend.api.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { EmptyState } from "@/components/empty.state.tsx";
import { Panel } from "@/components/panel.tsx";
import { botName, managerPersona } from "@/lib/bot.persona.ts";
import { cn } from "@/lib/cn.ts";
import { clampShare } from "@/components/share.bar.tsx";
import { fmtPct, fmtUsd, plural } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";

/** Solid fill per division colour key; a team without one takes the next of `AUTO_FILL`, so neighbours never blend. */
const FILL: Record<string, string> = { blue: "bg-blue-500", green: "bg-green-500", amber: "bg-amber-500", red: "bg-red-500", purple: "bg-purple-500", slate: "bg-slate-400" };
const AUTO_FILL = ["bg-sky-500", "bg-violet-500", "bg-emerald-500", "bg-orange-500", "bg-pink-500"];
const OUTSIDE_FILL = "bg-foreground/30";
const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

/** Fill class per team, in list order: its own colour, else the next automatic one; outside teams is neutral. */
export function teamFills(items: readonly Pick<TeamSpend, "id" | "color">[]): string[] {
  let auto = 0;
  return items.map((t) => (t.id === null ? OUTSIDE_FILL : (t.color && FILL[t.color]) || AUTO_FILL[auto++ % AUTO_FILL.length]!));
}

/** Where a team's row links: the division page, or Sessions for work outside teams. */
export const teamHref = (t: Pick<TeamSpend, "id">, range?: string): string =>
  t.id === null ? hashHref("/sessions", { range }) : hashHref(`/divisions/${encodeURIComponent(t.id)}`, {});

/** The whole spend as one bar, a segment per team (hover or focus names it). */
function ShareStrip({ items, fills, total }: { items: TeamSpend[]; fills: string[]; total: number }) {
  return (
    <div role="img" aria-label={`Share of spend: ${items.map((t) => `${t.name} ${fmtPct(clampShare(t.cost_usd / total))}`).join(", ")}`}
      className="flex h-3 w-full gap-0.5 overflow-hidden rounded-full bg-muted">
      {items.map((t, i) => <span key={t.id ?? "outside"} title={`${t.name}: ${fmtUsd(t.cost_usd)}`} className={cn("h-full first:rounded-l-full last:rounded-r-full", fills[i])} style={{ width: `${clampShare(t.cost_usd / total) * 100}%` }} />)}
    </div>
  );
}

function AgentChip({ a, team, total }: { a: TeamSpend["agents"][number]; team: TeamSpend; total: number }) {
  const href = a.manager && team.id ? teamHref(team) : hashHref(`/agents/${encodeURIComponent(a.name)}`, { tab: "usage" });
  const lead = a.manager && team.id ? managerPersona(team.id) : null;
  const name = lead?.nickname ?? botName(a.name);
  const share = team.cost_usd ? a.cost_usd / team.cost_usd : 0;
  return (
    <li>
      <a href={href} title={`${name}: ${fmtUsd(a.cost_usd)} · ${fmtPct(clampShare(a.cost_usd / total))} of all spend`}
        className={cn("inline-flex min-h-9 items-center gap-1.5 rounded-full border bg-background py-0.5 pr-2.5 pl-0.5 text-xs hover:bg-surface-hover max-sm:min-h-11", FOCUS)}>
        <AgentAvatar role={a.name} manager={a.manager} icon={lead?.icon} size={24} decorative />
        <span className="font-medium">{name}</span>
        {a.manager && <span className="text-muted-foreground">manager</span>}
        <span className="tabular-nums text-muted-foreground">{fmtUsd(a.cost_usd)}</span>
        <span className="sr-only">, {fmtPct(clampShare(share))} of the team</span>
      </a>
    </li>
  );
}

function TeamRow({ t, fill, total, range }: { t: TeamSpend; fill: string; total: number; range?: string }) {
  const share = clampShare(t.cost_usd / total);
  return (
    <li className="flex flex-col gap-2 py-3 first:pt-0 last:pb-0">
      <div className="flex items-center gap-3">
        <span aria-hidden className={cn("h-9 w-1 shrink-0 rounded-full", fill)} />
        <span className="flex min-w-0 flex-1 items-center gap-2.5">
          {t.manager
            ? <AgentAvatar role={t.manager} manager icon={managerPersona(t.id ?? "default").icon} size={32} decorative />
            : <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground"><Users className="size-4" /></span>}
          <span className="flex min-w-0 flex-col leading-tight">
            <a href={teamHref(t, range)} className={cn("truncate rounded-sm text-sm font-medium underline-offset-2 hover:underline", FOCUS)}>{t.name}</a>
            <span className="truncate text-xs text-muted-foreground">
              {t.manager ? `Led by ${managerPersona(t.id ?? "default").nickname}` : "Sessions no team manager ran"}{t.unpriced ? ` · ${plural(t.unpriced, "request")} unpriced` : ""}
            </span>
          </span>
        </span>
        <span className="flex shrink-0 flex-col items-end leading-tight">
          <span className="text-sm font-semibold tabular-nums">{fmtUsd(t.cost_usd)}</span>
          <span className="text-xs tabular-nums text-muted-foreground">{fmtPct(share)}</span>
        </span>
      </div>
      <span aria-hidden className="ml-4 h-1.5 overflow-hidden rounded-full bg-foreground/10">
        <span className={cn("block h-full rounded-full", fill)} style={{ width: `${share * 100}%` }} />
      </span>
      {t.agents.length > 0 && (
        <ul aria-label={`Top agents in ${t.name}`} className="ml-4 flex flex-wrap gap-1.5">
          {t.agents.map((a) => <AgentChip key={`${a.name}-${a.manager ? "m" : ""}`} a={a} team={t} total={total} />)}
          {t.more > 0 && <li className="inline-flex min-h-9 items-center px-1 text-xs text-muted-foreground">+{t.more} more</li>}
        </ul>
      )}
    </li>
  );
}

const Skeleton = () => <div aria-hidden className="flex flex-col gap-3">{[0, 1, 2].map((i) => <div key={i} className="h-14 animate-pulse rounded-md bg-muted" />)}</div>;

/** "Spend by team": one share strip, then each division with its manager's face, cost, share and its top agents as face chips. */
export function TeamSpendPanel({ data, loading, error, range }: { data?: TeamSpendResponse; loading: boolean; error?: Error; range?: string }) {
  const items = data?.items ?? [];
  const total = data?.total_cost || 1;
  const fills = teamFills(items);
  return (
    <Panel title="Spend by team" action={<a href={hashHref("/divisions", {})} className={cn("inline-flex items-center rounded-sm text-xs text-muted-foreground hover:text-foreground max-sm:min-h-11", FOCUS)}>Divisions →</a>}>
      {error && !data && <p role="alert" className="text-sm text-tone-danger-fg">Couldn't load spend by team. {error.message}</p>}
      {!data && !error && loading && <Skeleton />}
      {data && !items.length && <EmptyState size="compact" icon={Users} title="No team spend yet" line="When a manager or its agents work in this period, their cost shows here." />}
      {items.length > 0 && (
        <>
          <ShareStrip items={items} fills={fills} total={total} />
          <ul aria-label="Spend by team" className="flex flex-col divide-y">
            {items.map((t, i) => <TeamRow key={t.id ?? "outside"} t={t} fill={fills[i]!} total={total} range={range} />)}
          </ul>
          {data?.truncated && <p className="text-xs text-muted-foreground">Only the largest groups are counted; narrow the period for exact numbers.</p>}
        </>
      )}
    </Panel>
  );
}
