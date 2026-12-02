import { Download, Star } from "lucide-react";
import type { AgentCard } from "../../server/market.types.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { fmtTokens } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { MARKET_PATH, toolRiskOf } from "@/lib/market.view.ts";

/** The agent's face: the market's icon id is only a hint, so every agent gets the robot avatar keyed by its slug. */
export function MarketIcon({ id, size }: { id: string; size: number }) {
  return <AgentAvatar role={id.split("/")[1] ?? id} size={size} decorative />;
}

/** Installed / Update chips of a card or detail; text, not colour alone. */
export function InstallChips({ installed }: { installed: AgentCard["installed"] }) {
  if (!installed) return null;
  return (
    <span className="flex flex-wrap gap-1">
      <ToneBadge tone="success">Installed v{installed.version}</ToneBadge>
      {installed.update && <ToneBadge tone="warning">Update available</ToneBadge>}
    </span>
  );
}

export const Rating = ({ rating }: { rating: AgentCard["rating"] }) =>
  rating.average === null || rating.count === 0
    ? <span className="text-muted-foreground">No ratings</span>
    : <span className="inline-flex items-center gap-1"><Star aria-hidden className="size-3.5" />{rating.average.toFixed(1)} <span className="text-muted-foreground">({rating.count})</span></span>;

/** One catalogue card; the whole card is a single link to the detail (no nested controls). */
export function MarketCard({ card, market }: { card: AgentCard; market: string }) {
  const risky = card.tools.map(toolRiskOf).filter((t) => t.risk === "high");
  return (
    <a
      href={hashHref(MARKET_PATH, { market, agent: card.id })}
      className="flex h-full min-h-11 flex-col gap-3 rounded-lg border bg-card p-4 text-card-foreground outline-hidden hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring"
    >
      <span className="flex items-start gap-3">
        <MarketIcon id={card.id} size={56} />
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="truncate text-base font-semibold">{card.title}</span>
          <span className="truncate text-xs text-muted-foreground">by {card.author.handle}{card.author.verified ? " (verified)" : ""}</span>
          <InstallChips installed={card.installed} />
        </span>
      </span>
      <span className="line-clamp-3 text-sm text-muted-foreground">{card.summary}</span>
      <span className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs">
        <ToneBadge>{card.category}</ToneBadge>
        {risky.length > 0 && <ToneBadge tone="danger">Can use {risky.map((t) => t.name).join(", ")}</ToneBadge>}
        <span className="inline-flex items-center gap-1"><Download aria-hidden className="size-3.5" />{fmtTokens(card.downloads)}</span>
        <Rating rating={card.rating} />
      </span>
    </a>
  );
}
