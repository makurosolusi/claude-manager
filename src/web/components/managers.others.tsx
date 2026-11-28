import type { OutsideSession } from "../../managers/outside.sessions.ts";
import { FailurePanel, type Failure } from "@/components/managers.failure.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { Button } from "@/components/ui/button.tsx";
import type { ContinueOpts } from "@/lib/continue.session.ts";
import { fmtProject } from "@/lib/format.ts";
import { continueOf, outsideWhere } from "@/lib/managers.list.ts";

interface Props {
  others: readonly OutsideSession[];
  /** Read-only dashboards get no buttons. */
  canWrite: boolean;
  busyId: string | null;
  /** The last failed continue and the session it was for; a 409 offers Fork here or Suspend inline. */
  fail: (Failure & { sessionId: string }) | null;
  onContinue: (o: OutsideSession, opts?: ContinueOpts) => void;
}

/** Sessions this host does not own; "Continue here" resumes only when allowed, otherwise "Fork here". */
export function OtherSessions({ others, canWrite, busyId, fail, onContinue }: Props) {
  if (others.length === 0) return null;
  const failed = fail ? others.find((o) => o.sessionId === fail.sessionId) : undefined;
  return (
    <section aria-labelledby="others-h" className="flex flex-col gap-2">
      <h2 id="others-h" className="text-sm font-semibold">Other live sessions</h2>
      {fail && <FailurePanel fail={fail} busy={busyId !== null} onSuspend={(id) => failed && onContinue(failed, { suspend: id })} onFork={failed && (() => onContinue(failed, { forceFork: true }))} />}
      <ul className="divide-y rounded-lg border">
        {others.map((o) => (
          <li key={o.sessionId} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 p-3">
            <span className="flex min-w-0 flex-col">
              <span className="truncate text-sm font-medium">{o.title ?? fmtProject(o.cwd)}</span>
              <span className="truncate font-mono text-xs text-muted-foreground">{fmtProject(o.cwd)}</span>
              <span className="text-xs text-muted-foreground">{outsideWhere(o)} · <RelativeTime iso={o.lastTs} /></span>
            </span>
            {canWrite && (
              <Button size="sm" variant="outline" disabled={busyId === o.sessionId} onClick={() => onContinue(o)} className="min-h-11 w-full sm:min-h-0 sm:w-auto">
                {busyId === o.sessionId ? "Working…" : continueOf(o).label}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
