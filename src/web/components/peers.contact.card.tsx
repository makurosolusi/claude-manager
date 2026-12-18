import { useState } from "react";
import { ManagerAvatar } from "@/components/manager.avatar.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { couldnt } from "@/lib/error.copy.ts";
import { hideProjects, presenceText, renameDevice, setBlocked, unlinkDevice, shortCallAddress, type PeerContact, type PeerManager, type PeerMe, type PeerProject } from "@/lib/peers.client.ts";

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** What a device's managers are doing, project by project; "Call" opens a conversation with one. All text is another device's: plain text only. */
function Projects({ projects, onCall, hidden, onToggleHidden, manageHint, here = false }: { projects: PeerProject[]; onCall: (m: PeerManager) => void; hidden?: string[]; onToggleHidden?: (project: string) => void; manageHint?: string; /** These managers run on this device: their short address leaves the device off. */ here?: boolean }) {
  if (projects.length === 0) return <p className="text-sm text-muted-foreground">No managers listed yet. Refresh asks the device for them.</p>;
  return (
    <ul className="flex flex-col gap-3">
      {projects.map((p) => (
        <li key={p.project} className="flex flex-col gap-1.5">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-medium">{p.project}</h3>
            {onToggleHidden && <label title={manageHint} className="flex items-center gap-1 text-xs text-muted-foreground"><input type="checkbox" checked={hidden?.includes(p.project) ?? false} disabled={manageHint !== undefined} onChange={() => onToggleHidden(p.project)} />Hide from linked devices</label>}
          </div>
          <ul className="flex flex-col gap-1">
            {p.managers.map((m) => (
              <li key={m.handle} className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted/40 px-2.5 py-1.5">
                <span className="flex min-w-0 flex-col text-sm">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <ManagerAvatar animal={m.animal} call={m.call} size={20} />
                    <span className="font-medium">{m.call || m.name || m.label}</span> <span className="text-muted-foreground">· {m.status}{m.task ? ` · ${m.task}` : ""}</span>
                  </span>
                  {m.callAddress && <span className="truncate text-xs text-muted-foreground" title={m.callAddress}>{shortCallAddress(m, here)}</span>}
                </span>
                <Button variant="outline" size="xs" onClick={() => onCall(m)}>Call</Button>
              </li>
            ))}
          </ul>
        </li>
      ))}
    </ul>
  );
}

/** This device: its name (renamable) and which projects linked devices may not see. */
export function MeCard({ me, onCall, onChanged, onError, manageHint }: { me: PeerMe; onCall: (m: PeerManager) => void; onChanged: () => void; onError: (m: string) => void; manageHint?: string }) {
  const [name, setName] = useState<string | null>(null);
  const run = async (what: string, fn: () => Promise<unknown>) => {
    try { await fn(); onChanged(); } catch (e) { onError(couldnt(what, msg(e))); }
  };
  const toggle = (project: string) => void run("change what linked devices see", () => hideProjects(me.hidden.includes(project) ? me.hidden.filter((p) => p !== project) : [...me.hidden, project]));
  return (
    <section aria-label="This device" className="flex flex-col gap-3 rounded-lg border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {name === null ? <h2 className="text-base font-semibold">{me.name} <span className="text-xs font-normal text-muted-foreground">#{me.tag} · this device</span></h2>
          : <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void run("rename this device", async () => { await renameDevice(name); setName(null); }); }}>
            <Input aria-label="Device name" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} autoFocus />
            <Button type="submit" size="sm" disabled={!name.trim()}>Save</Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setName(null)}>Cancel</Button>
          </form>}
        {name === null && <Button variant="outline" size="xs" onClick={() => setName(me.name)}>Rename</Button>}
      </div>
      <Projects projects={me.projects} onCall={onCall} hidden={me.hidden} onToggleHidden={toggle} manageHint={manageHint} here />
    </section>
  );
}

/** One linked device: name, short id, trust, presence, block and unlink, and what runs on it. */
export function ContactCard({ contact, now, onCall, onChanged, onError, manageHint }: { contact: PeerContact; now: number; onCall: (m: PeerManager) => void; onChanged: () => void; onError: (m: string) => void; manageHint?: string }) {
  const off = manageHint !== undefined;
  const [confirm, setConfirm] = useState(false);
  const run = async (what: string, fn: () => Promise<unknown>) => {
    try { await fn(); onChanged(); } catch (e) { onError(couldnt(what, msg(e))); }
  };
  return (
    <li className="flex flex-col gap-3 rounded-lg border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 className="truncate text-base font-semibold">{contact.name} <span className="text-xs font-normal text-muted-foreground">#{contact.tag}</span></h2>
          <p className="text-xs text-muted-foreground">{contact.trust === "mine" ? "Mine" : "Contact"} · {presenceText(contact, now)}{contact.blocked ? " · Blocked" : ""}</p>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" size="xs" disabled={off} title={manageHint} onClick={() => void run(contact.blocked ? "unblock this device" : "block this device", () => setBlocked(contact.deviceId, !contact.blocked))}>{contact.blocked ? "Unblock" : "Block"}</Button>
          {confirm
            ? <Button variant="destructive" size="xs" onClick={() => void run("unlink this device", () => unlinkDevice(contact.deviceId))}>Unlink for sure</Button>
            : <Button variant="ghost" size="xs" disabled={off} title={manageHint} onClick={() => setConfirm(true)}>Unlink</Button>}
        </div>
      </div>
      {contact.blocked ? <p className="text-sm text-muted-foreground">Blocked: nothing from this device reaches you.</p> : <Projects projects={contact.projects} onCall={onCall} />}
    </li>
  );
}
