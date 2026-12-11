import { memo } from "react";
import { GitBranch } from "lucide-react";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { ClaudeRowMenu, type RowMenuItem } from "@/components/claude.row.menu.tsx";
import { KindBadge } from "@/components/project.cells.tsx";
import { Spark } from "@/components/project.spark.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { cacheHitRate, fmtInt, fmtPct, fmtUsd, plural } from "@/lib/format.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { facesOf, projectName, type ProjectCardModel } from "@/lib/projects.view.ts";
import { CACHE_GOOD, CACHE_POOR, cacheLevel, sessionStatus } from "@/lib/status.level.ts";

const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
/** What the cache-hit badge means, in plain words (thresholds from status.level.ts). */
export const CACHE_EXPLAINER = `Cache hit: the share of prompt tokens Claude read from its prompt cache instead of paying full price for them. ${fmtPct(CACHE_GOOD)}+ is good; below ${fmtPct(CACHE_POOR)} usually means the same context is sent again at full price (short sessions, edited early messages), which costs more.`;

/** Cache-hit ratio as a small badge with an explainer; red when poor. */
export function CacheBadge({ ratio }: { ratio: number }) {
  return (
    <Tooltip content={CACHE_EXPLAINER} focusable side="top">
      <ToneBadge tone={cacheLevel(ratio)}><span className="sr-only">Cache hit </span><span aria-hidden>Cache </span>{fmtPct(ratio)}</ToneBadge>
    </Tooltip>
  );
}

/** Pulsing dot while live, else when the project was last active. */
export function Activity({ lastTs, now }: { lastTs: string | null; now: number }) {
  if (sessionStatus(lastTs, now) !== "live") return <span className="text-xs text-muted-foreground"><RelativeTime iso={lastTs} /></span>;
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-xs font-medium", TONE_CLASSES.success.text)}>
      <span aria-hidden className="relative flex size-2">
        <span className={cn("absolute inline-flex size-full rounded-full opacity-60 motion-safe:animate-ping", TONE_CLASSES.success.dot)} />
        <span className={cn("relative inline-flex size-2 rounded-full", TONE_CLASSES.success.dot)} />
      </span>
      Live
    </span>
  );
}

/** Overlapping agent faces with their names in the label. */
export function Faces({ faces }: { faces: { name: string; manager: boolean }[] }) {
  if (!faces.length) return <span className="text-xs text-fg-subtle">No named agents</span>;
  return (
    <span role="img" aria-label={`Agents: ${faces.map((f) => f.name).join(", ")}`} title={faces.map((f) => f.name).join(", ")} className="flex -space-x-1.5">
      {faces.map((f) => <AgentAvatar key={f.name} role={f.name} manager={f.manager} size={22} decorative className="rounded-full ring-2 ring-card" />)}
    </span>
  );
}

interface Props {
  card: ProjectCardModel;
  /** Spark and agents of the card; undefined while they load. */
  insight: { spark: number[]; agents: string[] } | undefined;
  now: number;
  totalCost: number;
  managers: ManagerRow[] | undefined;
  /** Deep link that opens this project's panel. */
  href: string;
  menu: RowMenuItem[];
}

const Shimmer = ({ className }: { className: string }) => <span aria-hidden className={cn("block animate-pulse rounded-sm bg-muted/70", className)} />;

/** Grid card: name over parent path, live pulse, spend sparkline, cost and share, sessions, cache health and faces; worktrees are included in every number. */
export const ProjectCard = memo(function ProjectCard({ card, insight, now, totalCost, managers, href, menu }: Props) {
  const { row: r, worktrees, total: t } = card;
  const share = totalCost > 0 ? t.cost_usd / totalCost : 0;
  const name = projectName(r);
  return (
    <article aria-label={name} className="group/card relative flex min-w-0 flex-col gap-3 rounded-lg border bg-card p-4 transition-colors hover:border-ring/60 hover:bg-surface-hover/40 focus-within:border-ring/60">
      <header className="flex min-w-0 items-start gap-2">
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-center gap-2">
            {/* Stretched link: the whole card opens the panel; controls above it stay clickable. */}
            <a href={href} className={cn("min-w-0 truncate text-[15px] font-semibold after:absolute after:inset-0 after:rounded-lg after:content-['']", FOCUS)}>{name}</a>
            {r.synthetic && <span className="relative z-10 shrink-0 rounded border border-dashed px-1 text-[10px] text-muted-foreground" title="This repo has no usage of its own; only its worktrees do">not opened</span>}
            {r.kind !== "project" && <span className="relative z-10 shrink-0"><KindBadge kind={r.kind} repo={r.repo} /></span>}
          </span>
          <span className="truncate font-mono text-[11px] text-muted-foreground" title={r.path_display}>{r.parent}</span>
        </div>
        <span className="flex shrink-0 items-center gap-1">
          <Activity lastTs={t.last_ts} now={now} />
          {menu.length > 0 && <span className="relative z-10 -my-1 -mr-2"><ClaudeRowMenu name={name} items={menu} /></span>}
        </span>
      </header>
      {insight ? <Spark values={insight.spark} label={`Spend over the period for ${name}`} width={280} height={36} className="h-9 w-full" /> : <Shimmer className="h-9 w-full" />}
      <dl className="grid grid-cols-3 gap-2 text-xs">
        <div className="flex flex-col gap-0.5"><dt className="text-muted-foreground">Cost</dt><dd className="text-sm font-semibold tabular-nums">{fmtUsd(t.cost_usd)}</dd></div>
        <div className="flex flex-col gap-0.5"><dt className="text-muted-foreground">Share</dt><dd className="text-sm tabular-nums">{fmtPct(share)}</dd></div>
        <div className="flex flex-col gap-0.5"><dt className="text-muted-foreground">Sessions</dt><dd className="text-sm tabular-nums">{fmtInt(t.sessions)}</dd></div>
      </dl>
      <footer className="flex min-w-0 items-center gap-2">
        {insight ? <Faces faces={facesOf(insight.agents, managers)} /> : <Shimmer className="h-5 w-20" />}
        {worktrees.length > 0 && (
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground" title={`Numbers include ${worktrees.map((w) => w.name).join(", ")}`}>
            <GitBranch aria-hidden className="size-3.5" />incl. {plural(worktrees.length, "worktree")}
          </span>
        )}
        <span className="relative z-10 ml-auto"><CacheBadge ratio={cacheHitRate(t)} /></span>
      </footer>
    </article>
  );
});

/** Placeholder card while projects load. */
export function ProjectCardSkeleton() {
  return (
    <div aria-hidden className="flex flex-col gap-3 rounded-lg border bg-card p-4">
      <div className="h-4 w-2/5 animate-pulse rounded-sm bg-muted" />
      <div className="h-3 w-3/5 animate-pulse rounded-sm bg-muted" />
      <div className="h-9 w-full animate-pulse rounded-sm bg-muted/70" />
      <div className="h-8 w-full animate-pulse rounded-sm bg-muted/50" />
    </div>
  );
}
