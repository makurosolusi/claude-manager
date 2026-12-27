import { Bot, Boxes, Clock, Layers, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import type { RequestRow, SessionDetailFull } from "../../server/session.detail.types.ts";
import type { SessionRow } from "../../server/dashboard.types.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { CostCell } from "@/components/cost.cell.tsx";
import { ModelBadge } from "@/components/model.badge.tsx";
import { cn } from "@/lib/cn.ts";
import { FAMILY_CLASSES } from "@/lib/color.tokens.ts";
import { cacheHitRate, fmtClockSeconds, fmtInt, fmtPct, fmtTokens, plural } from "@/lib/format.ts";
import { toolIcon } from "@/lib/icon.map.ts";
import { modelFamily } from "@/lib/model.tier.ts";
import { byRole } from "@/lib/session.agents.ts";

/** Most rows the agents list shows before "and N more". */
const TOP_ROLES = 6;
/** Most tool names one timeline step lists. */
const STEP_TOOLS = 4;

/** A titled block of the side panel. */
export function Section({ title, icon: Icon, aside, children }: { title: string; icon: LucideIcon; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h3 className="flex items-baseline justify-between text-xs font-medium tracking-wide text-muted-foreground uppercase"><span className="flex items-center gap-1.5 self-center"><Icon aria-hidden className="size-3.5 shrink-0" />{title}</span>{aside && <span className="normal-case tracking-normal">{aside}</span>}</h3>
      {children}
    </section>
  );
}

/** One stacked bar of the token kinds (input, cache read, cache write, output) with a legend and the cache hit rate. */
export function TokenBreakdown({ s }: { s: SessionRow }) {
  const parts = [
    { label: "Input", n: s.input, cls: "bg-chart-1" },
    { label: "Cache read", n: s.cache_read, cls: "bg-chart-2" },
    { label: "Cache write", n: s.cache_write, cls: "bg-chart-3" },
    { label: "Output", n: s.output, cls: "bg-chart-4" },
  ];
  const total = parts.reduce((n, p) => n + p.n, 0);
  return (
    <Section title="Tokens" icon={Layers} aside={<span className="text-xs text-muted-foreground">{fmtTokens(total)} · cache hit {fmtPct(cacheHitRate(s))}</span>}>
      <div role="img" aria-label={parts.map((p) => `${p.label} ${fmtTokens(p.n)}`).join(", ")} className="flex h-2 overflow-hidden rounded-full bg-muted">
        {total > 0 && parts.map((p) => <span key={p.label} className={p.cls} style={{ width: `${(p.n / total) * 100}%` }} />)}
      </div>
      <ul className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
        {parts.map((p) => (
          <li key={p.label} className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-muted-foreground"><span aria-hidden className={cn("size-2 rounded-xs", p.cls)} />{p.label}</span>
            <span className="tabular-nums">{fmtTokens(p.n)}</span>
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** Models by cost with a share bar in the family colour. */
export function ModelMix({ models }: Pick<SessionDetailFull, "models">) {
  const total = models.reduce((n, m) => n + m.cost_usd, 0);
  return (
    <Section title="Model mix" icon={Boxes}>
      {models.length === 0 ? <p className="text-sm text-muted-foreground">No requests yet.</p> : (
        <ul className="flex flex-col gap-2 text-sm">
          {models.map((m) => (
            <li key={m.key} className="flex flex-col gap-1">
              <span className="flex items-center justify-between gap-3"><ModelBadge model={m.key} /><span className="text-xs text-muted-foreground tabular-nums">{plural(m.requests, "request")} · <CostCell usd={m.cost_usd} unpriced={m.unpriced} /></span></span>
              <span aria-hidden className="block h-1 overflow-hidden rounded-full bg-muted"><span className={cn("block h-full rounded-full", FAMILY_CLASSES[modelFamily(m.key)].dot)} style={{ width: `${total ? (m.cost_usd / total) * 100 : 0}%` }} /></span>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

/** Agents rolled up per role: face, runs and cost, most expensive first. */
export function AgentsCost({ agents }: Pick<SessionDetailFull, "agents">) {
  const rows = byRole(agents);
  return (
    <Section title="Agents" icon={Bot} aside={<span className="text-xs text-muted-foreground">{plural(agents.length, "run")}</span>}>
      {rows.length === 0 ? <p className="text-sm text-muted-foreground">No agents. The main session did the work itself.</p> : (
        <ul className="flex flex-col gap-1 text-sm">
          {rows.slice(0, TOP_ROLES).map((r) => (
            <li key={r.role} className="flex items-center justify-between gap-3 py-1.5">
              <span className="flex min-w-0 items-center gap-2"><AgentAvatar role={r.role} size={20} decorative /><span className="truncate">{r.role}</span><span className="text-xs text-muted-foreground tabular-nums">× {fmtInt(r.runs)}</span></span>
              <CostCell usd={r.cost_usd} unpriced={r.unpriced} />
            </li>
          ))}
          {rows.length > TOP_ROLES && <li className="py-1.5 text-xs text-muted-foreground">and {plural(rows.length - TOP_ROLES, "more role")}</li>}
        </ul>
      )}
    </Section>
  );
}

/** Requests in order with the agent's face, model, tools called and cost: what happened, step by step. */
export function RequestTimeline({ rows, total, error }: { rows: RequestRow[] | undefined; total: number; error?: Error }) {
  return (
    <Section title="Timeline" icon={Clock} aside={rows && <span className="text-xs text-muted-foreground">{total > rows.length ? `first ${fmtInt(rows.length)} of ${fmtInt(total)}` : plural(total, "request")}</span>}>
      {error ? <p role="alert" className="text-sm text-tone-danger-fg">Couldn't load the timeline. {error.message}</p>
        : !rows ? <div aria-hidden className="h-40 animate-pulse rounded-md bg-muted" />
        : rows.length === 0 ? <p className="text-sm text-muted-foreground">No requests yet.</p> : (
        <ol className="relative flex flex-col gap-3 border-l pl-4">
          {rows.map((r) => (
            <li key={r.message_id} className="relative text-sm">
              <span aria-hidden className="absolute top-1.5 -left-[21px] size-2 rounded-full bg-border ring-2 ring-background" />
              <div className="flex items-center justify-between gap-2">
                <span className="flex min-w-0 items-center gap-1.5"><AgentAvatar role={r.role} size={16} decorative /><span className="truncate text-xs font-medium">{r.role}</span><ModelBadge model={r.model} /></span>
                <span className="shrink-0 text-xs text-muted-foreground tabular-nums"><time dateTime={r.ts}>{fmtClockSeconds(new Date(r.ts))}</time> · <CostCell usd={r.cost_usd} /></span>
              </div>
              {r.tools.length > 0 && (
                <div className="mt-1 flex flex-wrap gap-1">
                  {r.tools.slice(0, STEP_TOOLS).map((t, i) => { const Icon = toolIcon(t); return <span key={`${t}${i}`} className="inline-flex items-center gap-1 rounded-sm bg-muted px-1.5 py-0.5 font-mono text-[11px]"><Icon aria-hidden className="size-3" />{t}</span>; })}
                  {r.tools.length > STEP_TOOLS && <span className="text-[11px] text-muted-foreground">+{r.tools.length - STEP_TOOLS}</span>}
                </div>
              )}
            </li>
          ))}
        </ol>
      )}
    </Section>
  );
}
