import { ArrowRight, UserRound } from "lucide-react";
import { useId, useState } from "react";
import type { AgentRow } from "../../server/agents.types.ts";
import type { TiersResponse } from "../../server/tiers.types.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { TierCard } from "@/components/tier.card.tsx";
import { Truncate } from "@/components/ui/truncate.tsx";
import { buildHierarchy, TIER_LIST } from "@/lib/agents.hierarchy.ts";
import { Button } from "@/components/ui/button.tsx";
import { FAMILY_CLASSES, TONE_CLASSES } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { TIER_ICON, UI_ICON } from "@/lib/icon.map.ts";
import { modelFamily, tierFamily, type Tier } from "@/lib/model.tier.ts";
import { newerSuggestion, normalizeModelId } from "@/lib/tier.models.ts";
import { personaOf } from "../../roles/roles.persona.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    mainIn: "Main agent in at least one install", unmanaged: (n: number) => `Not managed (${n})`, title: "Hierarchy", you: "You (owner)",
    noMain: "No main agent. Sessions start as plain Claude Code and delegate to agents by their description. To start a project's sessions as its manager, set a default division there, then run plain",
    loadTiers: "load tier models", retry: "Try again", tiersFailed: "Tier models failed to load", tiersLoading: "Loading tier models…", pinned: "Pinned (not affected by tier edits)",
  },
  {
    mainIn: "Agent utama di setidaknya satu pemasangan", unmanaged: (n) => `Tidak dikelola (${n})`, title: "Susunan", you: "Anda (pemilik)",
    noMain: "Tidak ada agent utama. Sesi mulai sebagai Claude Code biasa dan menyerahkan tugas ke agent menurut deskripsinya. Agar sesi sebuah proyek mulai sebagai manager-nya, atur divisi default di sana, lalu jalankan",
    loadTiers: "memuat model tier", retry: "Coba lagi", tiersFailed: "Model tier gagal dimuat", tiersLoading: "Memuat model tier…", pinned: "Dikunci (tidak terpengaruh perubahan tier)",
  },
);

interface Props {
  items: AgentRow[];
  tiers: TiersResponse | undefined;
  write: boolean;
  /** Set when `/api/tiers` failed: shows an inline error with Retry. */
  tiersError?: Error;
  onRetry?: () => void;
  onEdit: (tier: Tier, preselect?: string) => void;
}

/** Bot link: 40 px face and nickname (custom agents keep their own name), 44 px tall on phones. */
function BotLink({ a }: { a: AgentRow }) {
  const nick = personaOf(a.name, a.kind).nickname;
  return (
    <a href={`#/agents/${encodeURIComponent(a.name)}`} className="inline-flex min-h-11 items-center gap-2 rounded-sm text-sm outline-hidden hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">
      <AgentAvatar role={a.name} size={40} decorative />
      <Truncate className="min-w-0 font-medium">{nick}</Truncate>
      {nick !== a.name && <code className="font-mono text-xs text-muted-foreground">{a.name}</code>}
    </a>
  );
}

const NODE = "flex min-w-0 items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-sm";

function MainNode({ a, multiple }: { a: AgentRow; multiple: boolean }) {
  const Icon = a.tier ? TIER_ICON[a.tier] : TIER_ICON.other;
  const family = FAMILY_CLASSES[a.model_id ? modelFamily(a.model_id) : tierFamily(a.tier ?? "other")];
  return (
    <div className={NODE} title={multiple ? SAY().mainIn : undefined}>
      <UI_ICON.crown aria-hidden className="size-4 shrink-0" />
      <BotLink a={a} />
      <Icon aria-hidden className={cn("size-4 shrink-0", family.text)} />
      <Truncate className={cn("font-mono text-xs", family.text)}>{[a.alias, a.model_id].filter((v, i, r) => v && r.indexOf(v) === i).join(" → ") || "inherit"}</Truncate>
    </div>
  );
}

function Chips({ agents }: { agents: AgentRow[] }) {
  return (
    <ul className="flex flex-wrap gap-1.5">
      {agents.map((a) => (
        <li key={a.name} className={a.status === "disabled" ? "opacity-60" : undefined}>
          <BotLink a={a} />
        </li>
      ))}
    </ul>
  );
}

function Lane({ title, agents }: { title: string; agents: AgentRow[] }) {
  return (
    <div className="flex flex-col gap-1.5">
      <h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
      <Chips agents={agents} />
    </div>
  );
}

/** One collapsible lane (one heading for screen readers): open on sm+ screens, closed on phones. */
function Unmanaged({ agents }: { agents: AgentRow[] }) {
  const [open, setOpen] = useState(() => typeof matchMedia === "function" && matchMedia("(min-width: 40rem)").matches);
  return (
    <details open={open} onToggle={(e) => setOpen(e.currentTarget.open)} className="flex flex-col gap-1.5">
      <summary className="cursor-pointer rounded-sm outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">
        <h3 className="inline text-xs font-medium text-muted-foreground">{SAY().unmanaged(agents.length)}</h3>
      </summary>
      <div className="mt-1.5"><Chips agents={agents} /></div>
    </details>
  );
}

/** Owner → main agent → per-tier lanes, with pinned and unmanaged agents below. */
export function AgentsHierarchy({ items, tiers, write, tiersError, onRetry, onEdit }: Props) {
  const id = useId();
  const h = buildHierarchy(items);
  const loading = !tiers && !tiersError && items.length === 0;
  const say = SAY();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3">
      <h2 id={id} className="text-base font-semibold">{say.title}</h2>
      <div className="flex flex-wrap items-center gap-3">
        <div className={NODE}><UserRound aria-hidden className="size-4 shrink-0" />{say.you}</div>
        <ArrowRight aria-hidden className="size-4 text-muted-foreground" />
        {h.mains.length ? (
          <div className="flex flex-col gap-2">{h.mains.map((a) => <MainNode key={a.name} a={a} multiple={h.mains.length > 1} />)}</div>
        ) : (
          <div className="rounded-lg border border-dashed border-border px-3 py-2 text-sm text-muted-foreground">
            <p>{say.noMain} <code className="font-mono text-xs">claude</code>:</p>
            <code className="font-mono text-xs">claude-manager divisions default default</code>
          </div>
        )}
      </div>
      {tiersError && !tiers && (
        <p role="alert" className={cn("flex items-center gap-2 rounded-md border p-2 text-sm", TONE_CLASSES.danger.badge)}>
          <span className="min-w-0 flex-1">{couldnt(say.loadTiers, tiersError.message)}</span>
          {onRetry && <Button type="button" size="sm" variant="outline" className="max-sm:min-h-11" onClick={onRetry}>{say.retry}</Button>}
        </p>
      )}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-3">
        {TIER_LIST.map((t) => {
          const summary = tiers?.tiers.find((s) => s.tier === t);
          const price = summary && tiers?.models.find((m) => m.id === normalizeModelId(summary.model));
          return loading ? (
            <div key={t} aria-hidden className="h-40 animate-pulse rounded-lg border border-border bg-muted" />
          ) : (
            <TierCard
              key={t}
              tier={t}
              summary={summary}
              agents={h.tiers[t]}
              price={price ? { input: price.input_usd, output: price.output_usd } : undefined}
              newer={summary && tiers ? newerSuggestion(summary.model, tiers.models) : null}
              write={write}
              editBlocked={tiers ? undefined : tiersError ? say.tiersFailed : say.tiersLoading}
              onEdit={onEdit}
            />
          );
        })}
      </div>
      {h.pinned.length > 0 && <Lane title={say.pinned} agents={h.pinned} />}
      {h.unmanaged.length > 0 && <Unmanaged agents={h.unmanaged} />}
    </section>
  );
}
