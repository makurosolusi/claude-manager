import { Shuffle, TriangleAlert } from "lucide-react";
import type { SessionListRow } from "../../server/dashboard.types.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { CostCell } from "@/components/cost.cell.tsx";
import { ModelDot } from "@/components/model.badge.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { fmtInt, fmtModel, fmtPct, fmtProject, plural } from "@/lib/format.ts";
import { costShare, isOutlier, mixNote } from "@/lib/sessions.view.ts";
import { sessionStatus } from "@/lib/status.level.ts";

/** Role of a session recorded without a named main agent. */
const DEFAULT_ROLE = "main";
const FACE_PX = 20;
const STATUS_WORD = { live: "Live", idle: "Idle", ended: "Ended" } as const;

/** Live: a pulsing green dot; idle: an amber dot; ended: a hollow ring. Always carries its word for assistive tech. */
export function StatusDot({ lastTs, now }: { lastTs: string | null; now: number }) {
  const s = sessionStatus(lastTs, now);
  return (
    <span role="img" aria-label={STATUS_WORD[s]} title={STATUS_WORD[s]} className="relative inline-flex size-2.5 shrink-0 items-center justify-center">
      {s === "live" && <span aria-hidden className={cn("absolute inline-flex size-full rounded-full opacity-60 motion-safe:animate-ping", TONE_CLASSES.success.dot)} />}
      <span aria-hidden className={cn("relative inline-flex size-2 rounded-full", s === "live" ? TONE_CLASSES.success.dot : s === "idle" ? TONE_CLASSES.warning.dot : "border border-fg-subtle")} />
    </span>
  );
}

/** Project as a quiet mono chip (`acme/web`). */
export const ProjectTag = ({ cwd }: { cwd: string }) => (
  <span title={cwd} className="inline-flex max-w-[18ch] shrink-0 items-center truncate rounded-sm border bg-muted/40 px-1.5 font-mono text-[11px] leading-5 text-muted-foreground">
    {fmtProject(cwd)}
  </span>
);

/** Title (one line) and project chip; below sm a second line adds status, team and age, so a row reads as a card. */
export function SessionTitle({ r, now }: { r: SessionListRow; now: number }) {
  return (
    <span className="flex min-w-0 flex-col gap-1 max-sm:py-2">
      <span className="flex min-w-0 items-center gap-2">
        <span className="sm:hidden"><StatusDot lastTs={r.last_ts} now={now} /></span>
        <span title={r.title ?? r.id} className={cn("min-w-0 truncate font-medium text-foreground", r.title_source === "derived" && "font-normal text-muted-foreground")}>{r.title ?? r.id}</span>
        {r.project_cwd && <span className="max-sm:hidden"><ProjectTag cwd={r.project_cwd} /></span>}
      </span>
      <span className="flex min-w-0 items-center gap-2 text-xs text-fg-subtle sm:hidden">
        {r.project_cwd && <ProjectTag cwd={r.project_cwd} />}
        <TeamFaces r={r} compact />
        <span className="shrink-0"><RelativeTime iso={r.last_ts} /></span>
      </span>
    </span>
  );
}

/** The main agent's face, then up to three worker faces stacked, then the agent count; the tooltip names them. */
export function TeamFaces({ r, compact }: { r: Pick<SessionListRow, "main_agent" | "workers" | "agents">; compact?: boolean }) {
  const role = r.main_agent ?? DEFAULT_ROLE;
  const note = r.agents ? `${role} with ${plural(r.agents, "agent")}${r.workers.length ? `: mostly ${r.workers.join(", ")}` : ""}` : `${role}, no agents`;
  return (
    <Tooltip content={note} className="min-w-0 items-center">
      <span className="flex items-center gap-1.5" aria-label={note}>
        <AgentAvatar role={role} size={FACE_PX} decorative manager={role === "manager"} />
        {!compact && <span className="truncate text-xs text-muted-foreground max-lg:hidden">{role}</span>}
        {r.agents > 0 && (
          <span className="flex items-center">
            {!compact && r.workers.map((w, i) => <AgentAvatar key={w} role={w} size={FACE_PX - 4} decorative className={cn("rounded-full ring-2 ring-background", i > 0 && "-ml-1.5")} />)}
            <span className="ml-1 text-xs text-muted-foreground tabular-nums">{fmtInt(r.agents)}</span>
          </span>
        )}
      </span>
    </Tooltip>
  );
}

/** Main model as a chip (family dot + id, "+N" more); a routing mark and the model mix live in the tooltip. */
export function ModelChip({ r }: { r: SessionListRow }) {
  if (!r.model) return <span className="text-fg-subtle">—</span>;
  const note = mixNote(r.mix, r.requests, r.rerouted);
  const chip = (
    <span className="inline-flex max-w-full items-center gap-1.5 rounded-full border px-2 py-0.5 text-xs">
      <ModelDot model={r.model} />
      <span className="truncate font-mono">{fmtModel(r.model)}</span>
      {r.models > 1 && <span className="text-muted-foreground">+{r.models - 1}</span>}
      {r.rerouted > 0 && <Shuffle role="img" aria-label="routed" className={cn("size-3 shrink-0", TONE_CLASSES.warning.text)} />}
    </span>
  );
  return note ? <Tooltip focusable content={note} className="max-w-full">{chip}</Tooltip> : chip;
}

/** Cost; when the session is an outlier of the period, a share bar and an "unusually large" mark explain it. */
export function CostWithShare({ r, total, sessions }: { r: SessionListRow; total: number; sessions: number }) {
  const cost = <CostCell usd={r.cost_usd} unpriced={r.unpriced} />;
  if (!isOutlier(r.cost_usd, total, sessions)) return cost;
  const share = costShare(r.cost_usd, total);
  return (
    <Tooltip focusable content={`Unusually large: ${fmtPct(share)} of all spend in this period.`} className="flex-col items-end gap-1">
      <span className={cn("inline-flex items-center gap-1 font-semibold", TONE_CLASSES.warning.text)}>
        <TriangleAlert aria-hidden className="size-3" />{cost}
        <span className="sr-only">, unusually large: {fmtPct(share)} of the period</span>
      </span>
      <span aria-hidden className="block h-1 w-16 overflow-hidden rounded-full bg-muted">
        <span className={cn("block h-full rounded-full", TONE_CLASSES.warning.dot)} style={{ width: `${share * 100}%` }} />
      </span>
    </Tooltip>
  );
}
