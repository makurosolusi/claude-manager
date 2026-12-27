import { ManagerAvatar } from "@/components/manager.avatar.tsx";
import { ProjectName } from "@/components/name.mark.tsx";
import { StatusPill } from "@/components/status.pill.tsx";
import { Button } from "@/components/ui/button.tsx";
import { managerStatus } from "@/lib/managers.status.ts";
import { managerName, shortCallAddress,type PeerManager, type PeerProject } from "@/lib/peers.client.ts";
import { PEERS_SAY } from "@/lib/peers.words.ts";

/** The states said in words; another device may send one this version does not know. */
const STATES = new Set(["starting", "working", "needs_you", "waiting", "stuck", "suspended", "exited"]);

/**
 * What a device's managers are doing, project by project; "Call" opens a conversation with one (left out when `onCall` is absent).
 * All text is another device's: plain text only. `here`: these managers run on this device, so their short address leaves the device off.
 */
export function PeerProjects({ projects, onCall, here = false }: { projects: PeerProject[]; onCall?: (m: PeerManager) => void; here?: boolean }) {
  const t = PEERS_SAY();
  if (projects.length === 0) return <p className="text-sm text-muted-foreground">{t.noneListed}</p>;
  return (
    <ul className="flex flex-col gap-3">
      {projects.map((p) => (
        <li key={p.project} className="flex flex-col gap-1.5">
          <h4 className="flex min-w-0 text-sm font-medium"><ProjectName name={p.project} /></h4>
          <ul className="flex flex-col gap-1">
            {p.managers.map((m) => (
              <li key={m.handle} className="flex min-h-11 flex-wrap items-center justify-between gap-2 rounded-md bg-muted/40 px-2.5 py-1.5">
                <span className="flex min-w-0 flex-col text-sm">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <ManagerAvatar animal={m.animal} call={m.call} size={20} />
                    <span className="font-medium">{managerName(m)}</span>
                    {STATES.has(m.status)
                      ? <StatusPill variant="dot" className="text-xs text-muted-foreground" status={managerStatus({ status: m.status, createdAt: "" } as Parameters<typeof managerStatus>[0], Date.now())} />
                      : <span className="text-muted-foreground">{m.status}</span>}
                    {m.task && <span className="min-w-0 truncate text-muted-foreground" title={m.task}>· {m.task}</span>}
                  </span>
                  {m.callAddress && <span className="truncate text-xs text-muted-foreground" title={m.callAddress}>{shortCallAddress(m, here)}</span>}
                </span>
                {onCall && <Button variant="outline" size="xs" aria-label={t.callName(managerName(m))} onClick={() => onCall(m)}>{t.call}</Button>}
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}
