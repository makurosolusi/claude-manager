import { Square } from "lucide-react";
import type { WorkerView } from "../../host/workers.types.ts";
import type { DivisionView } from "../../server/divisions.types.ts";
import type { HealthItem, ManagerRow } from "../../server/managers.types.ts";
import { BotIdentity } from "@/components/bot.identity.tsx";
import { FaceStack } from "@/components/face.stack.tsx";
import { ReasonLine } from "@/components/managers.cells.tsx";
import type { Ask } from "@/components/managers.dialogs.tsx";
import { managerFace, projectOf } from "@/components/managers.persona.ts";
import { TeamChip } from "@/components/managers.unified.cells.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { StatusPill } from "@/components/status.pill.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { workspaceHref } from "@/components/workspace.rail.tsx";
import { presenceOf } from "@/lib/bot.persona.ts";
import { cn } from "@/lib/cn.ts";
import { managerHash } from "@/lib/continue.session.ts";
import { callNameOf } from "@/lib/manager.callname.ts";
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
  /** The project or the owner's name for this manager ("billing-api", "Q3 numbers"). */
  name: string;
  detail?: HomeDetail;
  activity?: Activity;
  health?: HealthItem;
  /** Today's estimated spend; undefined while unknown. */
  spentUsd?: number;
  canWrite: boolean;
  ctl: RowCtl;
  ask: Ask;
  /** Divisions: the manager's persona, team colour and roster. */
  teams?: readonly DivisionView[];
}

/** Where Open goes: the manager's chat in Workspace, or its own page for a terminal manager (Workspace cannot type to a terminal). */
export const openHref = (m: Pick<ManagerRow, "id" | "cwd" | "mode">): string => (m.mode === "terminal" ? managerHash(m.id) : workspaceHref(m.cwd, m.id));

/** One manager on Home, as a bot: face and nickname, its team, who works for it right now, what it said last, and Open / Stop / Resume. */
export function HomeCard({ m, name, detail, activity, health, spentUsd, canWrite, ctl, ask, teams = [] }: CardProps) {
  const status = managerStatus(m, useNow(), runningOf(detail?.workers));
  const workers = (detail?.workers ?? []).filter((w) => LIVE.includes(w.status));
  const hidden = !m.name && projectOf(m.cwd) === null; // privacy mode hid the folder: name the bot only
  const f = managerFace(m.agent, hidden ? null : name, teams, m.division);
  const a = actionsFor(m, status);
  const busy = ctl.busyId === m.id;
  const doing = status.key === "working" ? activity?.doing : null;
  const last = activity?.last ?? detail?.last;
  const busyTypes = new Set(workers.filter((w) => w.status === "running").map((w) => w.type));
  const roster = f.team?.roster ?? [];
  const who = callNameOf(m, f.nickname); // the call name the sidebar shows, not the persona
  const label = hidden ? who : `${who} (${name})`;
  return (
    <li className={cn("relative flex min-w-0 flex-col gap-3 overflow-hidden rounded-xl border bg-card p-4 text-card-foreground", workers.length > 0 && "border-tone-info-border")}>
      {workers.length > 0 && <span aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-0.5 bg-tone-info-fg/60 motion-safe:animate-pulse" />}
      <BotIdentity name={f.role} manager size="lg" label={who} line={f.line} presence={presenceOf(status.key)} href={managerHash(m.id)} />
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <StatusPill status={status} pending={ctl.pending[m.id]} className="shrink-0" />
        {doing && <p className="min-w-0 text-sm">{doing}</p>}
        <ReasonLine r={reasonOf(status, health)} canWrite={canWrite} busy={busy} onAction={(x) => ctl.health(m, x)} />
      </div>
      {workers.length > 0 && (
        <ul aria-label={`Working for ${who}`} className="flex flex-col gap-2 rounded-lg bg-muted/40 p-2">
          {workers.map((w) => (
            <li key={w.taskId} className="flex min-w-0 items-center gap-2 text-xs">
              <BotIdentity name={w.type} size="sm" presence={w.stalled ? "waiting" : w.status === "running" ? "working" : "waiting"} className="shrink-0" />
              {w.description && <span className="min-w-0 truncate text-muted-foreground" title={w.description}>{w.description}</span>}
              <span className={`ml-auto shrink-0 ${w.stalled ? "text-tone-warning-fg" : "text-muted-foreground"}`}>{workerState(w)}</span>
            </li>
          ))}
        </ul>
      )}
      {last && <p className="line-clamp-2 text-sm break-words text-muted-foreground"><span className="sr-only">Last message: </span>{last}</p>}
      <div className="mt-auto flex flex-wrap items-center gap-2 border-t pt-3">
        {m.division && <TeamChip name={m.division} team={f.team} />}
        {roster.length > 0 && <FaceStack bots={roster.map((r) => ({ name: r, presence: busyTypes.has(r) ? "working" as const : "idle" as const }))} label={`${f.team!.implicit ? "Default" : f.team!.name} team`} size={22} live={busyTypes.size > 0} />}
        <span className="ml-auto text-xs text-muted-foreground tabular-nums">
          {spentUsd ? `est. ${fmtUsd(spentUsd)} today · ` : ""}<RelativeTime iso={m.lastEventAt ?? m.createdAt} />
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <a href={openHref(m)} aria-label={`Open ${label}`} className={cn(buttonVariants({ size: "sm" }), "max-sm:min-h-11")}>Open</a>
        {canWrite && (a.primary === "resume" || a.primary === "restore") && (
          <Button size="sm" variant="outline" disabled={busy} aria-label={`${ACTION_LABEL[a.primary]} ${label}`} onClick={() => ctl.resume(m, a.primary === "restore" ? "vault" : "resume")} className="max-sm:min-h-11">{busy ? "Working…" : ACTION_LABEL[a.primary]}</Button>
        )}
        {canWrite && a.others.includes("stop") && (
          <Button size="icon-sm" variant="ghost" className="ml-auto max-sm:size-11" disabled={busy} aria-label={`Stop ${label}`} title="Stop"
            onClick={() => (stopNeedsConfirm(m, workers.length) ? ask("stop", m, workers.length) : ctl.stop(m))}><Square aria-hidden /></Button>
        )}
      </div>
    </li>
  );
}
