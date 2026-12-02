import type { ReactNode } from "react";
import { ArrowUpCircle, Copy, Ellipsis, ExternalLink, Flame, GitCompareArrows, GitPullRequestArrow, Network, Pencil, Play, Power, SquareArrowOutUpRight, Trash2 } from "lucide-react";
import type { AgentRow } from "../../server/agents.types.ts";
import type { AgentOps } from "@/components/agent.ops.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { removeKind, type MarketByName } from "@/lib/agents.facets.ts";
import { ownerLink } from "@/lib/agents.owner.ts";
import { hashHref } from "@/lib/hash.route.ts";

const ITEM = "flex min-h-11 w-full items-center gap-2 px-3 py-2 text-left text-sm outline-hidden hover:bg-surface-hover focus-visible:bg-surface-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-60 sm:min-h-9";
const DANGER = "text-tone-danger-fg";

/** An agent claude-manager can place in a division: pool agents and Claude Code's built-ins. */
export const inPool = (r: Pick<AgentRow, "kind" | "source">): boolean => r.kind !== "external" || r.source === "builtin";

export interface MenuProps {
  row: AgentRow;
  write: boolean;
  ops: AgentOps;
  market: MarketByName;
  /** Compare toggle; omitted on the agent page. */
  compare?: { on: boolean; full: boolean; toggle: () => void };
  /** Hides Open (the agent page itself). */
  here?: boolean;
}

const close = (el: HTMLElement) => (el.closest("[popover]") as HTMLElement | null)?.hidePopover?.();

/** The "⋯" menu of an agent: open, edit, divisions, duplicate, on/off, updates and remove, each only where it works. */
export function AgentMenu({ row, write, ops, market, compare, here }: MenuProps) {
  const path = `/agents/${encodeURIComponent(row.name)}`;
  const m = market.get(row.name);
  const owner = ownerLink(row);
  const remove = removeKind(row);
  const link = (href: string, icon: ReactNode, label: string) => <a role="menuitem" href={href} className={ITEM}>{icon}{label}</a>;
  const act = (icon: ReactNode, label: string, run: () => void, cls = "") => (
    <button type="button" role="menuitem" className={`${ITEM} ${cls}`} onClick={(e) => { close(e.currentTarget); run(); }}>{icon}{label}<span className="sr-only"> {row.name}</span></button>
  );
  const I = "size-4 shrink-0";
  const items = [
    !here && link(hashHref(path), <SquareArrowOutUpRight aria-hidden className={I} />, "Open"),
    write && row.kind !== "external" && link(hashHref(path, { edit: "1" }), <Pencil aria-hidden className={I} />, "Edit"),
    write && inPool(row) && act(<Network aria-hidden className={I} />, "Add to division…", () => ops.askDivisions([row.name])),
    write && row.kind !== "external" && act(<Copy aria-hidden className={I} />, "Duplicate", () => ops.duplicate(row)),
    compare && (
      <button type="button" role="menuitem" className={ITEM} aria-pressed={compare.on} disabled={compare.full && !compare.on} title={compare.full && !compare.on ? "Three agents are already being compared" : undefined}
        onClick={(e) => { close(e.currentTarget); compare.toggle(); }}>
        <GitCompareArrows aria-hidden className={I} />{compare.on ? "Remove from compare" : "Compare"}<span className="sr-only"> {row.name}</span>
      </button>
    ),
    write && row.kind === "preset" && (row.status === "enabled"
      ? act(<Power aria-hidden className={I} />, "Disable", () => ops.setEnabled([row], false))
      : act(<Play aria-hidden className={I} />, "Enable", () => ops.setEnabled([row], true))),
    m && link(hashHref("/market", { agent: m.id }), m.update ? <ArrowUpCircle aria-hidden className={I} /> : <ExternalLink aria-hidden className={I} />, m.update ? `Update to v${m.latest}` : "View in market"),
    row.upstream_changed && link(hashHref(path, { tab: "source" }), <GitPullRequestArrow aria-hidden className={I} />, "Take upstream…"),
    owner && link(owner.href, <ExternalLink aria-hidden className={I} />, owner.label),
    write && remove && act(remove === "fire" ? <Flame aria-hidden className={I} /> : <Trash2 aria-hidden className={I} />, remove === "fire" ? "Fire…" : "Remove…", () => ops.askRemove([row]), DANGER),
  ].filter(Boolean);
  return (
    <Popover label={`Actions for ${row.name}`} align="end" trigger={(t) => (
      <Button size="icon-sm" variant="ghost" aria-label={`More actions for ${row.name}`} className="relative z-10 max-sm:size-11" {...t}><Ellipsis aria-hidden /></Button>
    )}>
      <div role="menu" aria-label={`Actions for ${row.name}`} className="flex w-60 flex-col py-1"
        onKeyDown={(e) => {
          if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
          const all = [...e.currentTarget.querySelectorAll<HTMLElement>("[role=menuitem]:not([disabled])")];
          const i = all.indexOf(document.activeElement as HTMLElement);
          all[(i + (e.key === "ArrowDown" ? 1 : all.length - 1)) % all.length]?.focus();
          e.preventDefault();
        }}>
        {items.map((it, i) => <div key={i} className="contents">{it}</div>)}
      </div>
    </Popover>
  );
}
