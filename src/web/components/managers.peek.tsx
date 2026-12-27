import type { WorkerView } from "../../host/workers.types.ts";
import type { DivisionView } from "../../server/divisions.types.ts";
import type { HealthItem, ManagerRow } from "../../server/managers.types.ts";
import { BotIdentity } from "@/components/bot.identity.tsx";
import { Formerly } from "@/managers/manager.former.tsx";
import { costText, ReasonLine } from "@/components/managers.cells.tsx";
import { liveWorkers } from "@/components/managers.list.tsx";
import { managerFace, projectOf } from "@/components/managers.persona.ts";
import { PEEK_SAY } from "@/components/managers.row.words.ts";
import { SourceBadge, StatusDot, TeamChip } from "@/components/managers.unified.cells.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { SidePanel } from "@/components/side.panel.tsx";
import { actOfStatus } from "@/components/status.pill.tsx";
import { buttonVariants } from "@/components/ui/button.tsx";
import { workspaceHref } from "@/components/workspace.rail.tsx";
import { notChecked } from "@/components/workspace.team.tsx";
import { presenceOf } from "@/lib/bot.persona.ts";
import { useSeen } from "@/lib/home.workers.ts";
import { callNameOf } from "@/lib/manager.callname.ts";
import { cn } from "@/lib/cn.ts";
import { managerHash } from "@/lib/continue.session.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { privacyHidden } from "@/lib/privacy.ts";
import { reasonOf } from "@/lib/managers.reason.ts";
import type { RowCtl } from "@/lib/managers.row.use.ts";
import type { UnifiedRow } from "@/lib/managers.unified.ts";
import type { SelfWork } from "@/lib/selfwork.ts";

const LINK = "rounded-sm text-sm underline underline-offset-4 outline-hidden max-sm:inline-flex max-sm:min-h-11 max-sm:items-center focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

/** Where Open goes: the manager's chat in Workspace, or its own page for a terminal manager (Workspace cannot type to a terminal). */
export const openHref = (m: Pick<ManagerRow, "id" | "cwd" | "mode">): string => (m.mode === "terminal" ? managerHash(m.id) : workspaceHref(m.cwd, m.id));

interface Props {
  /** The row to show; null keeps the panel closed. */
  row: UnifiedRow | null;
  teams: readonly DivisionView[];
  /** Live workers of the row's host manager, when known. */
  workers?: readonly WorkerView[];
  onClose: () => void;
  /** The same signals and actions the list row uses, so both give the same reason and button. */
  health?: Record<string, HealthItem>;
  selfWork?: Record<string, SelfWork>;
  ctl?: RowCtl;
  canWrite?: boolean;
}

/** A manager at a glance without leaving the list: who it is, what it does now, who works for it, its team, and the way in. */
export function ManagerPeek({ row, teams, workers, onClose, health, selfWork, ctl, canWrite = false }: Props) {
  const t = PEEK_SAY();
  const { r, stale, unchecked, helpersUnchecked } = useSeen(row);
  if (!r) return <SidePanel open={false} title={t.manager} onClose={onClose}>{null}</SidePanel>;
  const f = managerFace(r.agent, r.name, teams, r.division);
  const live = liveWorkers(workers as WorkerView[] | undefined);
  const roster = f.team?.roster ?? [];
  const busy = new Set(live.filter((w) => w.status === "running").map((w) => w.type));
  const who = r.m ? callNameOf(r.m, f.nickname) : f.nickname;
  const m = r.m;
  const reason = unchecked ? null : m ? reasonOf(r.status, health?.[m.id], selfWork?.[m.id]) : r.status.reason ? { text: r.status.reason, tone: "muted" as const } : null;
  return (
    <SidePanel open title={who} description={f.line} onClose={onClose}>
      <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-4 py-5 sm:px-6">
        <div className="flex flex-col gap-3">
          <BotIdentity name={f.role} manager animal={m?.animal} size="lg" label={who} presence={presenceOf(r.status.key)} act={actOfStatus(r.status)} />
          <Formerly aliases={m?.aliases} />
          <ReasonLine r={reason} canWrite={canWrite && !!ctl} busy={stale || (!!m && ctl?.busyId === m.id)} onAction={(a) => m && ctl?.health(m, a)} />
          <span className="flex flex-wrap items-center gap-2"><StatusDot r={r} /><TeamChip name={r.division} team={f.team} /><SourceBadge source={r.source} /></span>
        </div>
        <section aria-labelledby="peek-now" className="flex flex-col gap-2">
          <h3 id="peek-now" className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{t.workingNow}</h3>
          {live.length === 0
            ? <p className="text-sm text-muted-foreground">{unchecked || helpersUnchecked ? notChecked() : r.workers ? r.workersText : t.noHelpers(who)}</p>
            : <ul className="flex flex-col gap-3">
                {live.map((w) => <li key={w.taskId}><BotIdentity name={w.type} line={w.description || w.status} presence={w.status === "running" ? "working" : "waiting"} act={w.status === "paused" ? "paused" : undefined} /></li>)}
              </ul>}
        </section>
        {roster.length > 0 && (
          <section aria-labelledby="peek-team" className="flex flex-col gap-2">
            <h3 id="peek-team" className="text-xs font-medium tracking-wide text-muted-foreground uppercase">{t.team}</h3>
            <ul aria-label={t.teamLabel(f.team!.implicit ? null : f.team!.name)} className="grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-3">
              {roster.map((n) => <li key={n} className={busy.has(n) ? undefined : "opacity-75"}><BotIdentity name={n} size="sm" presence={busy.has(n) ? "working" : "idle"} /></li>)}
            </ul>
            <a href={hashHref(`/divisions/${encodeURIComponent(f.team!.id)}`)} className={cn(LINK, "w-fit")}>{t.seeTeam}</a>
          </section>
        )}
        <dl className="grid grid-cols-[7rem_1fr] gap-x-4 gap-y-2 text-sm">
          <dt className="text-muted-foreground">{t.project}</dt><dd className="min-w-0 break-words">{r.cwd && !projectOf(r.cwd) ? <span className="text-muted-foreground">{privacyHidden()}</span> : <>{r.name}{r.path && <span className="block font-mono text-xs break-all text-muted-foreground">{r.path}</span>}</>}</dd>
          <dt className="text-muted-foreground">{t.costToday}</dt><dd className="tabular-nums">{costText(r.costUsd)}</dd>
          <dt className="text-muted-foreground">{t.lastActivity}</dt><dd><RelativeTime iso={r.lastActivity} clock /></dd>
        </dl>
      </div>
      <footer className="flex shrink-0 flex-wrap justify-end gap-2 border-t px-4 py-3 sm:px-6">
        {r.m && r.m.mode !== "terminal" && <a href={openHref(r.m)} className={cn(buttonVariants({ variant: "outline" }), "max-sm:min-h-11")}>{t.openWorkspace}</a>}
        <a href={hashHref(r.href)} className={cn(buttonVariants(), "max-sm:min-h-11")}>{t.open(who)}</a>
      </footer>
    </SidePanel>
  );
}
