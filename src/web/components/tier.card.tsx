import { CostCell } from "@/components/cost.cell.tsx";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { Button } from "@/components/ui/button.tsx";
import type { AgentRow } from "../../server/agents.types.ts";
import type { TierSummary } from "../../server/tiers.types.ts";
import { botName } from "@/lib/bot.persona.ts";
import { CENTRAL_NAME } from "@/lib/central.ts";
import { FAMILY_CLASSES, TONE_CLASSES } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { fmtInt, plural } from "@/lib/format.ts";
import { TIER_ALIAS } from "@/lib/agents.hierarchy.ts";
import { TIER_ICON, UI_ICON } from "@/lib/icon.map.ts";
import { modelFamily, tierFamily, type Tier } from "@/lib/model.tier.ts";
import { fmtPrice, type LiveTier } from "@/lib/tier.models.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    autoTitle: "Moves to the newest model of this family by itself", auto: "Auto · newest", edit: "Edit",
    agents: (n: number) => plural(n, "agent"), requests: (n: string) => `${n} requests`, spent: "est.", per30d: "in 30 days",
    use: (model: string) => `Use ${model}`, newer: (model: string) => `Newer: ${model}`,
    cliHint: (tier: string) => `Change with claude-manager tier set ${tier} <model-id>`,
    label: (tier: string) => `${tier} tier`, mainAgent: "Main agent", pinned: (alias: string) => `Pinned to the ${alias} alias: still follows this tier's model`,
  },
  {
    autoTitle: "Pindah sendiri ke model terbaru dari keluarga ini", auto: "Auto · terbaru", edit: "Edit",
    agents: (n) => `${fmtInt(n)} agent`, requests: (n) => `${n} permintaan`, spent: "perkiraan", per30d: "dalam 30 hari",
    use: (model) => `Pakai ${model}`, newer: (model) => `Lebih baru: ${model}`,
    cliHint: (tier) => `Ubah dengan claude-manager tier set ${tier} <model-id>`,
    label: (tier) => `Tier ${tier}`, mainAgent: "Agent utama", pinned: (alias) => `Dipatok ke alias ${alias}: tetap mengikuti model tier ini`,
  },
);

const MAX_CHIPS = 8;
const MAX_CHIPS_NARROW = 4;
const FOCUS = "focus-ring-inset";

/** The name an agent goes by on the Models page; Central is a proper name. */
export const properName = (agent: string, otherwise: string): string => (agent === CENTRAL_NAME.toLowerCase() ? CENTRAL_NAME : otherwise);

interface Props {
  tier: Tier;
  /** Server summary; undefined while tiers load, then the card falls back to the agents' own data. */
  summary?: TierSummary & LiveTier;
  agents: AgentRow[];
  price?: { input: number | null; output: number | null };
  newer: string | null;
  write: boolean;
  /** Why Edit is unavailable (tiers not loaded); the button is disabled with this tooltip. */
  editBlocked?: string;
  onEdit: (tier: Tier, preselect?: string) => void;
}

/** One tier lane: icon, alias, configured model, price, 30-day usage, "Auto · newest" or (pinned) a newer-model hint, and the agents routed through it. */
export function TierCard({ tier, summary, agents, price, newer: hinted, write, editBlocked, onEdit }: Props) {
  const auto = !!summary?.follows_latest;
  const newer = auto ? null : hinted; // an auto tier moves to the newest by itself
  const Icon = TIER_ICON[tier];
  const alias = TIER_ALIAS[tier];
  const model = summary?.model ?? agents.find((a) => a.model_id)?.model_id ?? null;
  const family = FAMILY_CLASSES[model ? modelFamily(model) : tierFamily(tier)];
  const hint = [summary?.env, !write && model ? SAY().cliHint(tier) : null].filter(Boolean).join(" · ");
  const t = SAY();
  const extra = (n: number) => (agents.length > n ? agents.length - n : 0);
  return (
    <article aria-label={t.label(`${tier[0]!.toUpperCase()}${tier.slice(1)}`)} className="flex min-w-0 flex-col gap-3 rounded-lg border border-border bg-card p-4 text-card-foreground">
      {/* Name and chips wrap in their own column; Edit never shrinks, so a narrow card stacks the chips instead of clipping Edit. */}
      <header className="flex items-start gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 py-1.5">
          <span className="flex items-center gap-2">
            <Icon aria-hidden className={cn("size-4 shrink-0", family.text)} />
            <h3 className="text-sm font-semibold capitalize">{tier}</h3>
          </span>
          <span className="rounded-sm border border-border px-1.5 font-mono text-xs text-muted-foreground">{alias}</span>
          {auto && <span title={t.autoTitle} className={cn("rounded-sm border px-1.5 text-xs whitespace-nowrap", TONE_CLASSES.info.badge)}>{t.auto}</span>}
        </div>
        {write && (
          <Button type="button" size="sm" variant="outline" className={cn("shrink-0 min-h-9 max-sm:min-h-11", FOCUS)} disabled={!!editBlocked} title={editBlocked} onClick={() => onEdit(tier)}>
            <UI_ICON.edit aria-hidden />{t.edit}
          </Button>
        )}
      </header>
      <div className="flex flex-col gap-1">
        <span title={hint || undefined} className={cn("truncate font-mono text-sm", family.text)}>{model ?? "—"}</span>
        <span className="text-xs text-muted-foreground">{summary ? fmtPrice(price?.input ?? null, price?.output ?? null) : "—"}</span>
        <span className="text-xs text-muted-foreground tabular-nums">
          {t.agents(agents.length)}
          {summary ? (
            <> · {t.requests(fmtInt(summary.requests_30d))} · {t.spent} <CostCell usd={summary.cost_30d} unpriced={summary.unpriced_30d} /> {t.per30d}</>
          ) : ` · ${t.requests("—")} · —`}
        </span>
        {newer && (write ? (
          <button type="button" onClick={() => onEdit(tier, newer)} className={cn("w-fit rounded-sm border px-1.5 font-mono text-xs max-sm:min-h-11", TONE_CLASSES.info.badge, FOCUS)}>
            {t.use(newer)}
          </button>
        ) : (
          <span className={cn("w-fit rounded-sm border px-1.5 font-mono text-xs", TONE_CLASSES.info.badge)}>{t.newer(newer)}</span>
        ))}
      </div>
      <ul className="flex flex-wrap gap-1.5">
        {agents.slice(0, MAX_CHIPS).map((a, i) => (
          <li key={a.name} className={cn("flex items-center gap-1 whitespace-nowrap",a.status === "disabled" && "opacity-60", i >= MAX_CHIPS_NARROW && "max-sm:hidden")}>
            {a.main_agent && <UI_ICON.crown aria-label={t.mainAgent} className="size-3.5 shrink-0" />}
            <a href={`#/agents/${encodeURIComponent(a.name)}`} className={cn("inline-flex items-center rounded-sm max-sm:min-h-11", FOCUS)}><span className="inline-flex items-center gap-1.5"><AgentAvatar role={a.name} size={20} decorative /><span className="text-xs" title={a.name}>{properName(a.name, botName(a.name, a.kind))}</span></span></a>
            {a.pin && <span title={t.pinned(a.pin)} className="shrink-0 rounded-sm border border-border px-1 text-xs text-muted-foreground">Pin</span>}
          </li>
        ))}
        {extra(MAX_CHIPS_NARROW) > 0 && <li className="text-xs text-muted-foreground sm:hidden">+{extra(MAX_CHIPS_NARROW)}</li>}
        {extra(MAX_CHIPS) > 0 && <li className="text-xs text-muted-foreground max-sm:hidden">+{extra(MAX_CHIPS)}</li>}
      </ul>
    </article>
  );
}
