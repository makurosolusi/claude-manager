import { CircleCheck, FolderGit2, Shuffle, TriangleAlert } from "lucide-react";
import type { SessionListRow } from "../../server/dashboard.types.ts";
import { ActMark } from "@/components/act.mark.tsx";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { CostCell } from "@/components/cost.cell.tsx";
import { STACK_GAP } from "@/components/face.stack.tsx";
import { ModelMark } from "@/components/model.badge.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { Tooltip } from "@/components/ui/tooltip.tsx";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { fmtInt, fmtModel, fmtPct, fmtProject, plural } from "@/lib/format.ts";
import { chatName } from "@/lib/plain.names.ts";
import { costShare, isOutlier, mixNote } from "@/lib/sessions.view.ts";
import { sessionStatus } from "@/lib/status.level.ts";
import { words } from "../../lang/lang.ts";

/** Role of a session recorded without a named main agent. */
const DEFAULT_ROLE = "main";
const FACE_PX = 20;
const SAY = words(
  {
    live: "Live", idle: "Idle", ended: "Ended", routed: "routed",
    team: (role: string, n: number, mostly: string) => `${role} with ${plural(n, "agent")}${mostly ? `: mostly ${mostly}` : ""}`, solo: (role: string) => `${role}, no agents`,
    large: (pct: string) => `Unusually large: ${pct} of all spend in this period.`, largeShort: (pct: string) => `, unusually large: ${pct} of the period`,
  },
  {
    live: "Aktif", idle: "Diam", ended: "Selesai", routed: "dialihkan",
    team: (role, n, mostly) => `${role} dengan ${fmtInt(n)} agent${mostly ? `: kebanyakan ${mostly}` : ""}`, solo: (role) => `${role}, tanpa agent`,
    large: (pct) => `Luar biasa besar: ${pct} dari seluruh biaya di periode ini.`, largeShort: (pct) => `, luar biasa besar: ${pct} dari periode`,
  },
);
/** The word of a session status, in the current language. */
export const statusWord = (s: "live" | "idle" | "ended"): string => SAY()[s];

/** Live: the working picture; idle: the cup; ended: a check. Always carries its word for assistive tech. */
export function StatusDot({ lastTs, now }: { lastTs: string | null; now: number }) {
  const s = sessionStatus(lastTs, now);
  return (
    <span role="img" aria-label={statusWord(s)} title={statusWord(s)} className="inline-flex size-3 shrink-0 items-center justify-center">
      {s === "ended" ? <CircleCheck aria-hidden className="size-3 text-fg-subtle" /> : <ActMark act={s === "live" ? "think" : "idle"} size={12} />}
    </span>
  );
}

/** Project as a quiet mono chip (`acme/web`). */
export const ProjectTag = ({ cwd, className }: { cwd: string; className?: string }) => (
  <span title={cwd} className={cn("inline-flex max-w-[calc(18ch+1.75rem)] shrink-0 items-center gap-1 rounded-sm bg-foreground/[0.04] px-1.5 align-bottom font-mono text-[11px] leading-5 text-muted-foreground", className)}>
    <FolderGit2 aria-hidden className="size-3 shrink-0" />
    <span className="min-w-0 truncate">{fmtProject(cwd)}</span>
  </span>
);

/** Title (one line) and project chip; below sm a second line adds status, team and age, so a row reads as a card. */
export function SessionTitle({ r, now }: { r: SessionListRow; now: number }) {
  return (
    <span className="flex min-w-0 flex-col gap-1 max-sm:py-2">
      <span className="flex min-w-0 items-center gap-2">
        <span className="sm:hidden"><StatusDot lastTs={r.last_ts} now={now} /></span>
        <span title={r.title ?? r.id} className={cn("min-w-0 truncate font-medium text-foreground", r.title_source === "derived" && "font-normal text-muted-foreground")}>{chatName(r.title, r.last_ts)}</span>
        {r.project_cwd && <span className="max-sm:hidden"><ProjectTag cwd={r.project_cwd} /></span>}
      </span>
      <span className="flex min-w-0 items-center gap-2 text-xs text-fg-subtle sm:hidden">
        {r.project_cwd && <ProjectTag cwd={r.project_cwd} className="min-w-0 shrink" />}
        <span className="shrink-0"><TeamFaces r={r} compact /></span>
        <span className="shrink-0"><RelativeTime iso={r.last_ts} /></span>
      </span>
    </span>
  );
}

/** The main agent's face, then up to three worker faces in a row, then the agent count; the tooltip names them. */
export function TeamFaces({ r, compact }: { r: Pick<SessionListRow, "main_agent" | "workers" | "agents">; compact?: boolean }) {
  const role = r.main_agent ?? DEFAULT_ROLE;
  const note = r.agents ? SAY().team(role, r.agents, r.workers.join(", ")) : SAY().solo(role);
  return (
    <Tooltip content={note} className="min-w-0 items-center">
      <span className="flex items-center gap-1.5" aria-label={note}>
        <AgentAvatar role={role} size={FACE_PX} decorative manager={role === "manager"} />
        {!compact && <span className="truncate text-xs text-muted-foreground max-lg:hidden">{role}</span>}
        {r.agents > 0 && (
          <span className={cn("flex items-center", STACK_GAP)}>
            {!compact && r.workers.map((w) => <AgentAvatar key={w} role={w} size={FACE_PX - 4} decorative className="ring-2 ring-background" />)}
            <span className="text-xs text-muted-foreground tabular-nums">{fmtInt(r.agents)}</span>
          </span>
        )}
      </span>
    </Tooltip>
  );
}

/** Main model as a chip (family picture + id, "+N" more); a routing mark and the model mix live in the tooltip. */
export function ModelChip({ r }: { r: SessionListRow }) {
  if (!r.model) return <span className="text-fg-subtle">—</span>;
  const note = mixNote(r.mix, r.requests, r.rerouted);
  const chip = (
    <span className="inline-flex max-w-full items-center gap-1.5 rounded-full bg-foreground/[0.04] px-2 py-0.5 text-xs">
      <ModelMark model={r.model} />
      <span className="truncate font-mono">{fmtModel(r.model)}</span>
      {r.models > 1 && <span className="text-muted-foreground">+{r.models - 1}</span>}
      {r.rerouted > 0 && <Shuffle role="img" aria-label={SAY().routed} className={cn("size-3 shrink-0", TONE_CLASSES.warning.text)} />}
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
    <Tooltip focusable content={SAY().large(fmtPct(share))} className="flex-col items-end gap-1">
      <span className={cn("inline-flex items-center gap-1 font-semibold", TONE_CLASSES.warning.text)}>
        <TriangleAlert aria-hidden className="size-3" />{cost}
        <span className="sr-only">{SAY().largeShort(fmtPct(share))}</span>
      </span>
      <span aria-hidden className="block h-1 w-16 overflow-hidden rounded-full bg-muted">
        <span className={cn("block h-full rounded-full", TONE_CLASSES.warning.dot)} style={{ width: `${share * 100}%` }} />
      </span>
    </Tooltip>
  );
}
