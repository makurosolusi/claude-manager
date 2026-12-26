import { memo } from "react";
import { GitBranch } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { ClaudeRowMenu, type RowMenuItem } from "@/components/claude.row.menu.tsx";
import { STACK_FACE, stackOverlap } from "@/components/face.stack.tsx";
import { KindBadge } from "@/components/project.cells.tsx";
import { Spark } from "@/components/project.spark.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { cacheHitRate, fmtInt, fmtPct, fmtUsd, plural } from "@/lib/format.ts";
import { useLang } from "@/lib/lang.use.ts";
import { words } from "../../lang/lang.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { facesOf, projectName, type ProjectCardModel } from "@/lib/projects.view.ts";
import { CACHE_GOOD, CACHE_POOR, cacheLevel, sessionStatus } from "@/lib/status.level.ts";

const FOCUS = "focus-ring-inset";
const SAY = words(
  {
    explain: (good: string, poor: string) => `Cache hit: the share of prompt tokens Claude read from its prompt cache instead of paying full price for them. ${good}+ is good; below ${poor} usually means the same context is sent again at full price (short sessions, edited early messages), which costs more.`,
    cacheHit: "Cache hit ", live: "Live", noAgents: "No named agents", agents: (names: string) => `Agents: ${names}`,
    notOpened: "not opened", notOpenedTip: "This repo has no usage of its own; only its worktrees do",
    spend: (name: string) => `Spend over the period for ${name}`, cost: "Cost", share: "Share", sessions: "Sessions",
    includes: (names: string) => `Numbers include ${names}`, incl: (n: number) => `incl. ${plural(n, "worktree")}`,
  },
  {
    explain: (good, poor) => `Cache hit: bagian token prompt yang dibaca Claude dari cache sehingga tidak dibayar penuh. ${good}+ itu baik; di bawah ${poor} biasanya berarti konteks yang sama dikirim lagi dengan harga penuh (session pendek, pesan awal diubah), jadi lebih mahal.`,
    cacheHit: "Cache hit ", live: "Aktif", noAgents: "Belum ada agent bernama", agents: (names) => `Agent: ${names}`,
    notOpened: "belum dibuka", notOpenedTip: "Repo ini sendiri belum dipakai; hanya worktree-nya",
    spend: (name) => `Biaya ${name} selama periode ini`, cost: "Biaya", share: "Porsi", sessions: "Session",
    includes: (names) => `Angka sudah termasuk ${names}`, incl: (n) => `termasuk ${fmtInt(n)} worktree`,
  },
);
/** What the cache-hit badge means, in plain words (thresholds from status.level.ts). */
export const cacheExplainer = (): string => SAY().explain(fmtPct(CACHE_GOOD), fmtPct(CACHE_POOR));

/** Cache-hit ratio as a small badge with an explainer; red when poor. */
export function CacheBadge({ ratio }: { ratio: number }) {
  const tone = cacheLevel(ratio);
  return (
    <Tooltip content={cacheExplainer()} focusable side="top">
      <ToneBadge tone={tone === "success" ? "neutral" : tone}><span className="sr-only">{SAY().cacheHit}</span><span aria-hidden>Cache </span>{fmtPct(ratio)}</ToneBadge>
    </Tooltip>
  );
}

/** The working picture while live, else when the project was last active. */
export function Activity({ lastTs, now }: { lastTs: string | null; now: number }) {
  if (sessionStatus(lastTs, now) !== "live") return <span className="text-xs text-muted-foreground"><RelativeTime iso={lastTs} /></span>;
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-xs font-medium", TONE_CLASSES.success.text)}>
      <ActMark act="think" size={12} />
      {SAY().live}
    </span>
  );
}

/** Overlapping agent faces with their names in the label. */
export function Faces({ faces }: { faces: { name: string; manager: boolean }[] }) {
  if (!faces.length) return <span className="text-xs text-fg-subtle">{SAY().noAgents}</span>;
  return (
    <span role="img" aria-label={SAY().agents(faces.map((f) => f.name).join(", "))}title={faces.map((f) => f.name).join(", ")} className="flex">
      {faces.map((f, i) => (
        <span key={f.name} style={{ marginLeft: i > 0 ? stackOverlap(22) : undefined }} className={cn("relative inline-flex ring-card", STACK_FACE)}>
          <AgentAvatar role={f.name} manager={f.manager} size={22} decorative />
        </span>
      ))}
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
  useLang();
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
            {r.synthetic && <span className="relative z-10 shrink-0 rounded border border-dashed px-1 text-[10px] text-muted-foreground" title={SAY().notOpenedTip}>{SAY().notOpened}</span>}
            {r.kind !== "project" && <span className="relative z-10 shrink-0"><KindBadge kind={r.kind} repo={r.repo} /></span>}
          </span>
          <span className="truncate font-mono text-[11px] text-muted-foreground" title={r.path_display}>{r.parent}</span>
        </div>
        <span className="flex shrink-0 items-center gap-1">
          <Activity lastTs={t.last_ts} now={now} />
          {menu.length > 0 && <span className="relative z-10 -my-1 -mr-2"><ClaudeRowMenu name={name} items={menu} /></span>}
        </span>
      </header>
      {insight ? <Spark values={insight.spark} label={SAY().spend(name)} width={280} height={36} className="h-9 w-full" /> : <Shimmer className="h-9 w-full" />}
      <dl className="grid grid-cols-3 gap-2 text-xs">
        <div className="flex flex-col gap-0.5"><dt className="text-muted-foreground">{SAY().cost}</dt><dd className="text-sm font-semibold tabular-nums">{fmtUsd(t.cost_usd)}</dd></div>
        <div className="flex flex-col gap-0.5"><dt className="text-muted-foreground">{SAY().share}</dt><dd className="text-sm tabular-nums">{fmtPct(share)}</dd></div>
        <div className="flex flex-col gap-0.5"><dt className="text-muted-foreground">{SAY().sessions}</dt><dd className="text-sm tabular-nums">{fmtInt(t.sessions)}</dd></div>
      </dl>
      <footer className="flex min-w-0 items-center gap-2">
        {insight ? <Faces faces={facesOf(insight.agents, managers)} /> : <Shimmer className="h-5 w-20" />}
        {worktrees.length > 0 && (
          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground" title={SAY().includes(worktrees.map((w) => w.name).join(", "))}>
            <GitBranch aria-hidden className="size-3.5" />{SAY().incl(worktrees.length)}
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
