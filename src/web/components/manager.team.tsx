import type { ManagerRecord } from "../../host/host.types.ts";
import type { WorkerView } from "../../host/workers.types.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { BotIdentity } from "@/components/bot.identity.tsx";
import type { WorkerGroup } from "@/components/manager.session.model.tsx";
import { LiveWorkers } from "@/components/manager.session.worker.list.tsx";
import { WorkersList } from "@/components/manager.session.workers.tsx";
import { managerFace, projectOf, useTeams } from "@/components/managers.persona.ts";
import { actOfStatus, StatusPill } from "@/components/status.pill.tsx";
import { botName, presenceOf } from "@/lib/bot.persona.ts";
import { callNameOf } from "@/lib/manager.callname.ts";
import { Truncate } from "@/components/ui/truncate.tsx";
import { cn } from "@/lib/cn.ts";
import { Z } from "@/lib/layers.ts";
import type { ToolCall } from "@/lib/managers.model.ts";
import { managerStatus, runningOf } from "@/lib/managers.status.ts";
import { useNow } from "@/lib/now.ts";

/** What "Message via manager" puts in the chat box; the owner finishes and sends it. */
export const viaManagerText = (w: Pick<WorkerView, "type" | "description">): string =>
  w.description ? `Tell the ${w.type} working on '${w.description}': ` : `Tell the ${w.type}: `;

/** How many workers of each role run right now. */
export const busyByRole = (workers: readonly Pick<WorkerView, "type" | "status">[] | null | undefined): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const w of workers ?? []) if (w.status === "running") out[w.type] = (out[w.type] ?? 0) + 1;
  return out;
};

interface Props {
  manager: ManagerRecord;
  workers: WorkerGroup[];
  /** Null/absent from an older host. */
  workerViews?: WorkerView[] | null;
  onWorkers?: (list: WorkerView[]) => void;
  tools: Record<string, ToolCall>;
  readOnly: boolean;
  /** Puts a text in the chat box without sending it; absent when there is no chat box. */
  onPrefill?: (text: string) => void;
}

/** The roster as an org chart: everyone this manager can hand work to, lit up (pulsing ring, "×2") while they work for it. */
function Roster({ roster, busy, lead }: { roster: readonly string[]; busy: Record<string, number>; lead: string }) {
  if (roster.length === 0) return null;
  return (
    <section aria-labelledby="team-roster" className="flex flex-col gap-3 border-b px-4 py-4">
      <h2 id="team-roster" className="text-xs font-medium tracking-wide text-muted-foreground uppercase">Who {lead} can hand work to</h2>
      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-4">
        {roster.map((r) => {
          const n = busy[r] ?? 0;
          return (
            <li key={r} className={cn("relative flex min-w-0 items-center gap-2 rounded-lg border p-2", n ? "border-tone-info-border bg-tone-info-bg/40" : "opacity-70")}>
              <span className="relative inline-flex shrink-0">
                <AgentAvatar role={r} size={36} decorative className={cn("rounded-full", n && "ring-2 ring-tone-info ring-offset-1 ring-offset-background")} />
                {n > 0 && <span aria-hidden className="absolute -inset-1 rounded-full ring-2 ring-tone-info/50 motion-safe:animate-pulse motion-reduce:hidden" />}
              </span>
              <span className="flex min-w-0 flex-col leading-tight">
                <Truncate className="text-sm font-medium">{botName(r)}</Truncate>
                <Truncate className="text-xs text-muted-foreground">{n ? `Working${n > 1 ? ` ×${n}` : ""}` : botName(r) === r ? "Idle" : `${r} · idle`}</Truncate>
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Team tab: the manager on top, its roster as an org chart with live presence, then the workers it started with their controls. */
export function TeamPanel({ manager: m, workers, workerViews, onWorkers, tools, readOnly, onPrefill }: Props) {
  const status = managerStatus(m, useNow(), runningOf(workerViews));
  const teams = useTeams();
  const f = managerFace(m.agent, m.name ?? projectOf(m.cwd), teams);
  return (
    <div aria-label="Team" role="group" className="flex flex-col">
      <div className={cn("sticky top-0 flex min-w-0 flex-wrap items-center justify-between gap-3 border-b bg-background px-4 py-4", Z.sticky)}>
        <BotIdentity name={f.role} manager size="lg" label={callNameOf(m, f.nickname)} line={f.line} presence={presenceOf(status.key)} act={actOfStatus(status)} />
        <StatusPill status={status} mark={false} />
      </div>
      <Roster roster={f.team?.roster ?? []} busy={busyByRole(workerViews)} lead={callNameOf(m, f.nickname)} />
      <section aria-label="Helpers"className="flex flex-col">
        {workerViews
          ? <LiveWorkers managerId={m.id} workers={workerViews} readOnly={readOnly} onWorkers={onWorkers} onMessage={onPrefill && ((w) => onPrefill(viaManagerText(w)))} />
          : <WorkersList workers={workers} tools={tools} />}
      </section>
    </div>
  );
}
