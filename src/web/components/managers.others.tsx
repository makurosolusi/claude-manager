import type { OutsideSession } from "../../managers/outside.sessions.ts";
import { RelativeTime } from "@/components/relative.time.tsx";
import { Button } from "@/components/ui/button.tsx";
import { fmtProject } from "@/lib/format.ts";
import { continueOf, outsideWhere } from "@/lib/managers.list.ts";

interface Props {
  others: readonly OutsideSession[];
  /** Read-only dashboards get no buttons. */
  canWrite: boolean;
  busyId: string | null;
  error: string | null;
  onContinue: (o: OutsideSession, how: "resume" | "fork") => void;
}

/** Sessions this host does not own; "Continue here" resumes only when allowed, otherwise "Fork here". */
export function OtherSessions({ others, canWrite, busyId, error, onContinue }: Props) {
  if (others.length === 0) return null;
  return (
    <section aria-labelledby="others-h" className="flex flex-col gap-2">
      <h2 id="others-h" className="text-sm font-semibold">Other live sessions</h2>
      {error && <p role="alert" className="text-sm text-tone-danger-fg">{error}</p>}
      <ul className="divide-y rounded-lg border">
        {others.map((o) => {
          const c = continueOf(o);
          return (
            <li key={o.sessionId} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 p-3">
              <span className="flex min-w-0 flex-col">
                <span className="truncate text-sm font-medium">{o.title ?? fmtProject(o.cwd)}</span>
                <span className="truncate font-mono text-xs text-muted-foreground">{fmtProject(o.cwd)}</span>
                <span className="text-xs text-muted-foreground">{outsideWhere(o)} · <RelativeTime iso={o.lastTs} /></span>
              </span>
              {canWrite && (
                <Button size="sm" variant="outline" disabled={busyId === o.sessionId} onClick={() => onContinue(o, c.how)} className="min-h-11 w-full sm:min-h-0 sm:w-auto">
                  {busyId === o.sessionId ? "Working…" : c.label}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
