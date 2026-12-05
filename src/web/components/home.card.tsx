import type { WorkerView } from "../../host/workers.types.ts";
import type { HealthItem, ManagerRow } from "../../server/managers.types.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { ReasonLine, StatusBadge } from "@/components/managers.cells.tsx";
import type { Ask } from "@/components/managers.dialogs.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { workspaceHref } from "@/components/workspace.rail.tsx";
import { managerHash } from "@/lib/continue.session.ts";
import { fmtUsd } from "@/lib/format.ts";
import type { HomeDetail } from "@/lib/home.workers.ts";
import { ACTION_LABEL, actionsFor, stopNeedsConfirm } from "@/lib/managers.actions.ts";
import type { Activity } from "@/lib/managers.live.ts";
import { reasonOf } from "@/lib/managers.reason.ts";
import type { RowCtl } from "@/lib/managers.row.use.ts";
import { managerStatus, runningOf } from "@/lib/managers.status.ts";
import { useNow } from "@/lib/now.ts";

const LIVE: readonly WorkerView["status"][] = ["running", "stopping", "paused"];
/** "running", "paused", "stopping" or "stalled, idle 7 min". */
export const workerState = (w: WorkerView): string => (w.stalled ? `stalled, idle ${w.idleMin ?? 0} min` : w.status);

export interface CardProps {
  m: ManagerRow;
  name: string;
  detail?: HomeDetail;
  activity?: Activity;
  health?: HealthItem;
  /** Today's estimated spend; undefined while unknown. */
  spentUsd?: number;
  canWrite: boolean;
  ctl: RowCtl;
  ask: Ask;
}

/** Where Open goes: the manager's chat in Workspace, or its own page for a terminal manager (Workspace cannot type to a terminal). */
export const openHref = (m: Pick<ManagerRow, "id" | "cwd" | "mode">): string => (m.mode === "terminal" ? managerHash(m.id) : workspaceHref(m.cwd, m.id));

/** One manager on Home: what it does, who works for it, its last message, today's cost, and Open / Stop / Resume. */
export function HomeCard({ m, name, detail, activity, health, spentUsd, canWrite, ctl, ask }: CardProps) {
  const status = managerStatus(m, useNow(), runningOf(detail?.workers));
  const workers = (detail?.workers ?? []).filter((w) => LIVE.includes(w.status));
  const a = actionsFor(m, status);
  const busy = ctl.busyId === m.id;
  const doing = status.key === "working" ? activity?.doing : null;
  const last = activity?.last ?? detail?.last;
  return (
    <li className="flex min-w-0 flex-col gap-2 rounded-lg border bg-card p-4 text-card-foreground">
      <div className="flex min-w-0 items-center gap-2">
        <AgentAvatar role={m.agent} size={32} manager decorative />
        <h3 className="min-w-0 flex-1 truncate text-sm font-semibold">{name}</h3>
        {m.division && <ToneBadge className="min-w-0 truncate">{m.division}</ToneBadge>}
        <StatusBadge s={ctl.pending[m.id] ? { ...status, label: ctl.pending[m.id]! } : status} />
      </div>
      {doing && <p className="text-sm">{doing}</p>}
      <ReasonLine r={reasonOf(status, health)} canWrite={canWrite} busy={busy} onAction={(x) => ctl.health(m, x)} />
      {workers.length > 0 && (
        <ul aria-label={`Workers of ${name}`} className="flex flex-col gap-1">
          {workers.map((w) => (
            <li key={w.taskId} className="flex min-w-0 items-center gap-1.5 text-xs">
              <AgentAvatar role={w.type} size={20} decorative />
              <span className="shrink-0 font-medium">{w.type}</span>
              {w.description && <span className="min-w-0 truncate text-muted-foreground" title={w.description}>{w.description}</span>}
              <span className={`ml-auto shrink-0 ${w.stalled ? "text-tone-warning-fg" : "text-muted-foreground"}`}>{workerState(w)}</span>
            </li>
          ))}
        </ul>
      )}
      {last && <p className="line-clamp-2 text-sm break-words text-muted-foreground"><span className="sr-only">Last message: </span>{last}</p>}
      <p className="text-xs text-muted-foreground tabular-nums">
        {spentUsd === undefined ? "—" : `est. ${fmtUsd(spentUsd)}`} today · <RelativeTime iso={m.lastEventAt ?? m.createdAt} />
      </p>
      <div className="mt-auto flex flex-wrap gap-2">
        <a href={openHref(m)} aria-label={`Open ${name}`} className={buttonVariants({ size: "sm", variant: "outline" })}>Open</a>
        {canWrite && (a.primary === "resume" || a.primary === "restore") && (
          <Button size="sm" variant="outline" disabled={busy} aria-label={`${ACTION_LABEL[a.primary]} ${name}`} onClick={() => ctl.resume(m, a.primary === "restore" ? "vault" : "resume")}>{busy ? "Working…" : ACTION_LABEL[a.primary]}</Button>
        )}
        {canWrite && a.others.includes("stop") && (
          <Button size="sm" variant="ghost" className="ml-auto" disabled={busy} aria-label={`Stop ${name}`}
            onClick={() => (stopNeedsConfirm(m, workers.length) ? ask("stop", m, workers.length) : ctl.stop(m))}>{busy ? "Working…" : "Stop"}</Button>
        )}
      </div>
    </li>
  );
}
