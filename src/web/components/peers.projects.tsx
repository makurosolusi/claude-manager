import { ManagerAvatar } from "@/components/manager.avatar.tsx";
import { Button } from "@/components/ui/button.tsx";
import { shortCallAddress, type PeerManager, type PeerProject } from "@/lib/peers.client.ts";

/**
 * What a device's managers are doing, project by project; "Call" opens a conversation with one (left out when `onCall` is absent).
 * All text is another device's: plain text only. `here`: these managers run on this device, so their short address leaves the device off.
 */
export function PeerProjects({ projects, onCall, here = false }: { projects: PeerProject[]; onCall?: (m: PeerManager) => void; here?: boolean }) {
  if (projects.length === 0) return <p className="text-sm text-muted-foreground">No managers listed yet. Refresh asks the device for them.</p>;
  return (
    <ul className="flex flex-col gap-3">
      {projects.map((p) => (
        <li key={p.project} className="flex flex-col gap-1.5">
          <h4 className="text-sm font-medium">{p.project}</h4>
          <ul className="flex flex-col gap-1">
            {p.managers.map((m) => (
              <li key={m.handle} className="flex min-h-11 flex-wrap items-center justify-between gap-2 rounded-md bg-muted/40 px-2.5 py-1.5">
                <span className="flex min-w-0 flex-col text-sm">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <ManagerAvatar animal={m.animal} call={m.call} size={20} />
                    <span className="font-medium">{m.call || m.name || m.label}</span> <span className="text-muted-foreground">· {m.status}{m.task ? ` · ${m.task}` : ""}</span>
                  </span>
                  {m.callAddress && <span className="truncate text-xs text-muted-foreground" title={m.callAddress}>{shortCallAddress(m, here)}</span>}
                </span>
                {onCall && <Button variant="outline" size="xs" aria-label={`Call ${m.call || m.name || m.label}`} onClick={() => onCall(m)}>Call</Button>}
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}
