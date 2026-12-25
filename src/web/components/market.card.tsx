import { ArrowUpCircle, BadgeCheck, CircleCheck, Download, ShieldAlert, ShieldCheck, Star, UserPlus } from "lucide-react";
import type { AgentCard } from "../../server/market.types.ts";
import { MarketIcon } from "@/components/market.icon.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { fmtTokens } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { MARKET_PATH, toolRiskOf } from "@/lib/market.view.ts";
import { SAY } from "@/lib/market.words.ts";

/** Installed / Update chips of a card or detail; text, not colour alone. */
export function InstallChips({ installed }: { installed: AgentCard["installed"] }) {
  if (!installed) return null;
  return (
    <span className="flex flex-wrap gap-1">
      <ToneBadge tone="success" icon={CircleCheck}>{SAY().installed(installed.version)}</ToneBadge>
      {installed.update && <ToneBadge tone="warning" icon={ArrowUpCircle}>{SAY().update}</ToneBadge>}
    </span>
  );
}

export const Rating = ({ rating }: { rating: AgentCard["rating"] }) =>
  rating.average === null || rating.count === 0
    ? <span className="text-muted-foreground">{SAY().noRatings}</span>
    : <span className="inline-flex items-center gap-1"><Star aria-hidden className="size-3.5 fill-current text-amber-500" />{rating.average.toFixed(1)} <span className="text-muted-foreground">({rating.count})</span></span>;

/** Risk of an agent's tools: high when it can run commands, write files or reach the network. */
export function RiskBadge({ tools }: { tools: readonly string[] }) {
  const risky = tools.map(toolRiskOf).filter((t) => t.risk === "high");
  if (tools.length === 0) return <ToneBadge tone="danger" icon={ShieldAlert}>{SAY().allTools}</ToneBadge>;
  return risky.length > 0
    ? <ToneBadge tone="danger" icon={ShieldAlert} className="max-w-56">{SAY().canUse(risky.map((t) => t.name).join(", "))}</ToneBadge>
    : <ToneBadge tone="success" icon={ShieldCheck}>{SAY().readOnlyTools}</ToneBadge>;
}

/**
 * One catalogue card. The title is the link (stretched over the card); Hire is a separate button above it, shown on
 * hover/focus on wide screens and always on touch, so there are no nested controls.
 */
export function MarketCard({ card, market, onHire, hiring }: { card: AgentCard; market: string; onHire?: (card: AgentCard) => void; hiring?: boolean }) {
  return (
    <article className="group relative flex h-full flex-col gap-3 rounded-xl border bg-card p-4 text-card-foreground transition-shadow focus-within:ring-2 focus-within:ring-ring hover:shadow-md">
      <div className="flex items-start gap-3">
        <MarketIcon id={card.id} icon={card.icon} market={market} size={52} />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h3 className="truncate text-base font-semibold">
            <a href={hashHref(MARKET_PATH, { market, agent: card.id })} className="outline-hidden after:absolute after:inset-0 after:rounded-xl after:content-[''] max-sm:inline-flex max-sm:min-h-11 max-sm:items-center">{card.title}</a>
          </h3>
          <p className="flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
            <span className="truncate">{card.author.handle}</span>
            {card.author.verified && <BadgeCheck aria-label={SAY().verified}className="size-3.5 shrink-0 text-tone-info-fg" />}
          </p>
        </div>
      </div>
      <p className="line-clamp-2 min-h-10 text-sm text-muted-foreground">{card.summary}</p>
      <div className="flex flex-wrap gap-1"><RiskBadge tools={card.tools} /><InstallChips installed={card.installed} /></div>
      <div className="mt-auto flex items-center justify-between gap-2 border-t pt-3 text-xs">
        <span className="flex items-center gap-3">
          <Rating rating={card.rating} />
          <span className="inline-flex items-center gap-1" title={SAY().downloads(card.downloads)}><Download aria-hidden className="size-3.5" />{fmtTokens(card.downloads)}<span className="sr-only">{SAY().downloadsNoun}</span></span>
        </span>
        {onHire && !card.installed && (
          <Button size="sm" disabled={hiring} aria-label={SAY().installAria(card.title)}onClick={() => onHire(card)}
            className="relative z-10 max-sm:min-h-11 sm:opacity-0 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100 sm:focus-visible:opacity-100">
            <UserPlus aria-hidden />{hiring ? SAY().checking : SAY().install}
          </Button>
        )}
      </div>
    </article>
  );
}

/** Placeholder card while the catalogue loads. */
export const CardSkeleton = () => (
  <div aria-hidden className="flex h-48 flex-col gap-3 rounded-xl border bg-card p-4">
    <div className="flex gap-3"><div className="size-13 animate-pulse rounded-lg bg-muted" /><div className="flex flex-1 flex-col gap-2 pt-1"><div className="h-4 w-2/3 animate-pulse rounded bg-muted" /><div className="h-3 w-1/3 animate-pulse rounded bg-muted" /></div></div>
    <div className="h-3 w-full animate-pulse rounded bg-muted" /><div className="h-3 w-4/5 animate-pulse rounded bg-muted" />
    <div className="mt-auto h-3 w-1/2 animate-pulse rounded bg-muted" />
  </div>
);
