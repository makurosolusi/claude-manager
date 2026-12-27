import { AlertTriangle, Bot } from "lucide-react";
import type { OutsideSession } from "../../managers/outside.sessions.ts";
import { FailurePanel, type Failure } from "@/components/managers.failure.tsx";
import { OTHERS_SAY } from "@/components/managers.more.words.ts";
import { RelativeTime } from "@/components/relative.time.tsx";
import { SelfWorkMeter } from "@/components/selfwork.meter.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { ProjectName } from "@/components/name.mark.tsx";
import { Button } from "@/components/ui/button.tsx";
import type { ContinueOpts } from "@/lib/continue.session.ts";
import { Truncate } from "@/components/ui/truncate.tsx";
import { fmtInt, fmtProject } from "@/lib/format.ts";
import { chatName } from "@/lib/plain.names.ts";
import { continueOf, outsideWhere } from "@/lib/managers.list.ts";
import type { SelfWork } from "@/lib/selfwork.ts";

/** The server adds `stalledWorkers` to each other-session row (from its workers' heartbeats). */
export type OtherRow = OutsideSession & { stalledWorkers?: number };

interface Props {
  others: readonly OtherRow[];
  /** Own-work counts per session id, when loaded. */
  work?: Record<string, SelfWork>;
  /** Read-only dashboards get no buttons. */
  canWrite: boolean;
  busyId: string | null;
  /** The last failed continue and the session it was for; a 409 offers Copy to a new manager or Suspend inline. */
  fail: (Failure & { sessionId: string }) | null;
  onContinue: (o: OutsideSession, opts?: ContinueOpts) => void;
}

/** Plain sessions this host does not own: "Continue in dashboard" when allowed, otherwise "Copy to a new manager"; the help text is always visible. */
export function OtherSessions({ others, work, canWrite, busyId, fail, onContinue }: Props) {
  if (others.length === 0) return null;
  const failed = fail ? others.find((o) => o.sessionId === fail.sessionId) : undefined;
  const t = OTHERS_SAY();
  return (
    <section aria-labelledby="others-h" className="flex flex-col gap-2">
      <h2 id="others-h" className="flex items-center gap-1.5 text-sm font-semibold"><Bot aria-hidden className="size-4 shrink-0 text-muted-foreground" />{t.title}</h2>
      {fail && <FailurePanel fail={fail} busy={busyId !== null} onSuspend={(id) => failed && onContinue(failed, { suspend: id })} onFork={failed && (() => onContinue(failed, { forceFork: true }))} />}
      <ul className="flex flex-col gap-1 rounded-lg bg-card">
        {others.map((o) => {
          const act = continueOf(o);
          return (
            <li key={o.sessionId} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 p-3">
              <span className="flex min-w-0 flex-col">
                <Truncate className="text-sm font-medium">{chatName(o.title, o.lastTs)}</Truncate>
                <ProjectName name={fmtProject(o.cwd)} className="font-mono text-xs text-muted-foreground" />
                <span className="text-xs text-muted-foreground">{outsideWhere(o)} · <RelativeTime iso={o.lastTs} /></span>
                {work?.[o.sessionId] && <SelfWorkMeter work={work[o.sessionId]} />}
                {!!o.stalledWorkers && <span><ToneBadge tone="warning" icon={AlertTriangle}>{t.stalled(fmtInt(o.stalledWorkers), o.stalledWorkers === 1)}</ToneBadge></span>}
                {canWrite && <span className="mt-1 max-w-prose text-xs text-muted-foreground">{act.help}</span>}
              </span>
              {canWrite && (
                <Button size="sm" variant="outline" busy={busyId === o.sessionId && "run"} disabled={busyId === o.sessionId} onClick={() => onContinue(o)} className="min-h-11 w-full sm:min-h-0 sm:w-auto">
                  {busyId === o.sessionId ? t.working : act.label}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
