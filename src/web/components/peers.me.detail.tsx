import { useState } from "react";
import type { RunChange } from "@/components/peers.contact.detail.tsx";
import { PeerProjects } from "@/components/peers.projects.tsx";
import { SidePanel } from "@/components/side.panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { hideProjects, renameDevice, type PeerManager, type PeerMe } from "@/lib/peers.client.ts";

/** This device in the side panel: its name (renamable), which projects every linked device is kept from, and its own managers. */
export function MeDetail({ me, manageHint, run, onCall, onClose }: { me: PeerMe; manageHint?: string; run: RunChange; onCall: (m: PeerManager) => void; onClose: () => void }) {
  const [name, setName] = useState<string | null>(null);
  const toggle = (project: string) => void run("change what linked devices see", () => hideProjects(me.hidden.includes(project) ? me.hidden.filter((p) => p !== project) : [...me.hidden, project]));
  return (
    <SidePanel open title={me.name} description={`#${me.tag} · This device`} onClose={onClose}>
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 py-4 sm:px-6">
        <section aria-label="Name" className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Name</h3>
          {name === null ? <div><Button variant="outline" size="sm" onClick={() => setName(me.name)}>Rename</Button></div>
            : <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void run("rename this device", () => renameDevice(name)).then((ok) => ok && setName(null)); }}>
              <Input aria-label="Device name" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} autoFocus />
              <Button type="submit" size="sm" disabled={!name.trim()}>Save</Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => setName(null)}>Cancel</Button>
            </form>}
        </section>
        <section aria-label="Hidden projects" className="flex flex-col gap-1">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Hidden from every linked device</h3>
          {manageHint && me.projects.length > 0 && <p className="text-sm text-muted-foreground">Change this on your computer.</p>}
          {me.projects.length === 0 && <p className="text-sm text-muted-foreground">No projects with managers yet.</p>}
          {me.projects.map((p) => (
            <label key={p.project} title={manageHint} className="flex min-h-11 items-center gap-3 text-sm sm:min-h-9">
              <input type="checkbox" className="size-4" checked={me.hidden.includes(p.project)} disabled={manageHint !== undefined} onChange={() => toggle(p.project)} />{p.project}
            </label>
          ))}
        </section>
        <section aria-label="Managers" className="flex flex-col gap-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Managers</h3>
          <PeerProjects projects={me.projects} onCall={onCall} here />
        </section>
      </div>
    </SidePanel>
  );
}
