import { DataTable, type Column } from "@/components/data.table.tsx";
import { CostCell } from "@/components/cost.cell.tsx";
import { cacheHitRate, fmtInt, fmtModel, fmtPct, fmtUsd } from "@/lib/format.ts";
import { ModelMark } from "@/components/model.badge.tsx";
import { TierBadge } from "@/components/tier.badge.tsx";
import { FAMILY_CLASSES } from "@/lib/color.tokens.ts";
import { tierFamily, type Tiers } from "@/lib/model.tier.ts";
import type { TierModelRow, TierRow } from "@/lib/tier.cost.ts";
import { cn } from "@/lib/cn.ts";
import { ShareBar } from "@/components/share.bar.tsx";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { tier: "Tier", requests: "Requests", cache: "Cache hit", per: "Cost / request", cost: "Cost (est.)", share: "Share", label: "Cost by tier" },
  { tier: "Tingkat", requests: "Permintaan", cache: "Cache hit", per: "Biaya / permintaan", cost: "Biaya (perkiraan)", share: "Porsi", label: "Biaya per tingkat" },
);

/** Flattened row: a tier header or one of its model sub-rows. */
type Row = { kind: "tier"; tier: TierRow } | { kind: "model"; tier: TierRow; model: TierModelRow };
const sums = (r: Row) => (r.kind === "tier" ? r.tier : r.model);

function TierLabel({ row, tiers }: { row: TierRow; tiers: Tiers | undefined }) {
  const configured = row.tier !== "other" ? tiers?.[row.tier] : undefined;
  return (
    <span className="flex min-w-0 items-baseline gap-2">
      <TierBadge tier={row.tier} tiers={tiers} />
      {configured && <span className="truncate font-mono text-xs text-fg-subtle">{fmtModel(configured)}</span>}
    </span>
  );
}

function ModelLabel({ model }: { model: string }) {
  return (
    <span className="flex min-w-0 items-center gap-2 pl-4">
      <ModelMark model={model} />
      <span className="truncate font-mono text-xs text-fg-subtle" title={model}>{fmtModel(model)}</span>
    </span>
  );
}

const sub = (r: Row) => r.kind === "model" && "text-xs text-fg-subtle";

function columns(tiers: Tiers | undefined): Column<Row>[] {
  const t = SAY();
  return [
    { id: "tier", header: t.tier, cell: (r) => (r.kind === "tier" ? <TierLabel row={r.tier} tiers={tiers} /> : <ModelLabel model={r.model.model} />) },
    { id: "requests", header: t.requests,align: "right", width: "w-24", hideBelow: "sm", cell: (r) => <span className={cn(sub(r))}>{fmtInt(sums(r).requests)}</span> },
    { id: "cache", header: t.cache,align: "right", width: "w-24", hideBelow: "md", cell: (r) => <span className={cn(sub(r))}>{sums(r).requests ? fmtPct(cacheHitRate(sums(r))) : "—"}</span> },
    {
      id: "per", header: t.per,align: "right", width: "w-28", hideBelow: "md",
      cell: (r) => <span className={cn(sub(r))}>{sums(r).requests ? fmtUsd(sums(r).cost_usd / sums(r).requests) : "—"}</span>,
    },
    { id: "cost", header: t.cost, align: "right", width: "w-28", cell: (r) => <span className={cn(sub(r))}><CostCell usd={sums(r).cost_usd} unpriced={sums(r).unpriced} /></span> },
    { id: "share", header: t.share,align: "right", width: "w-28", hideBelow: "sm", cell: (r) => <ShareBar share={sums(r).share} dim={r.kind === "model"} fill={FAMILY_CLASSES[tierFamily(r.tier.tier, tiers)].dot} /> },
  ];
}

/** Cost by tier table: one row per tier (think → work → basic → other) with indented model sub-rows. */
export function TierTable({ rows, tiers, loading, error, onRetry }: { rows: TierRow[] | undefined; tiers: Tiers | undefined; loading?: boolean; error?: Error; onRetry?: () => void }) {
  const flat = rows?.flatMap((t): Row[] => [{ kind: "tier", tier: t }, ...t.models.map((m): Row => ({ kind: "model", tier: t, model: m }))]);
  return (
    <DataTable
      label={SAY().label}
      rows={flat}
      columns={columns(tiers)}
      rowKey={(r) => (r.kind === "tier" ? r.tier.tier : `${r.tier.tier}/${r.model.model}`)}
      loading={loading}
      error={error}
      onRetry={onRetry}
      skeletonRows={4}
    />
  );
}
