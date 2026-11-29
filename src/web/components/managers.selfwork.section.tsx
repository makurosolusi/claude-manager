import type { ManagerRecord } from "../../host/host.types.ts";
import type { OutsideSession } from "../../managers/outside.sessions.ts";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { SelfWorkMeter } from "@/components/selfwork.meter.tsx";
import { fmtProject, plural } from "@/lib/format.ts";
import { AlertTriangle } from "lucide-react";
import { useSelfWork } from "@/lib/selfwork.ts";

/** The server adds `stalledWorkers` to each other-session row (from its workers' heartbeats). */
export type OtherRow = OutsideSession & { stalledWorkers?: number };

const SELF_WORK_MAX = 50;

/** "Own work" per manager and other live session, with stalled workers of other sessions (stop them from that session). */
export function OwnWorkSection({ managers, others }: { managers: readonly ManagerRecord[]; others: readonly OtherRow[] }) {
  const rows = [
    ...managers.map((m) => ({ id: m.id, name: fmtProject(m.cwd), stalled: 0 })),
    ...others.map((o) => ({ id: o.sessionId, name: o.title ?? fmtProject(o.cwd), stalled: o.stalledWorkers ?? 0 })),
  ].slice(0, SELF_WORK_MAX);
  const work = useSelfWork(rows.map((r) => r.id));
  if (rows.length === 0) return null;
  return (
    <section aria-labelledby="ownwork-h" className="flex flex-col gap-2">
      <h2 id="ownwork-h" className="text-sm font-semibold">Own work</h2>
      <ul className="divide-y rounded-lg border">
        {rows.map((r) => (
          <li key={r.id} className="flex min-w-0 flex-col gap-1 p-3">
            <span className="truncate text-sm font-medium">{r.name}</span>
            {work[r.id] ? <SelfWorkMeter work={work[r.id]} /> : <span className="text-xs text-muted-foreground">No manager activity yet.</span>}
            {r.stalled > 0 && (
              <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <ToneBadge tone="warning" icon={AlertTriangle}>{plural(r.stalled, "worker")} stalled</ToneBadge>
                Its manager was told; stop it from that session
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
