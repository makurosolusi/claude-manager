import { useState } from "react";
import { Bot, Lock, UserRound } from "lucide-react";
import { ProjectName } from "@/components/name.mark.tsx";
import type { RunChange } from "@/components/peers.contact.detail.tsx";
import { PeerProjects } from "@/components/peers.projects.tsx";
import { SidePanel } from "@/components/side.panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { hideProjects, renameDevice, type PeerManager, type PeerMe } from "@/lib/peers.client.ts";
import { PEERS_SAY } from "@/lib/peers.words.ts";

/** This device in the side panel: its name (renamable), which projects every linked device is kept from, and its own managers. */
export function MeDetail({ me, manageHint, run, onCall, onClose }: { me: PeerMe; manageHint?: string; run: RunChange; onCall: (m: PeerManager) => void; onClose: () => void }) {
  const [name, setName] = useState<string | null>(null);
  const t = PEERS_SAY();
  const toggle = (project: string) => void run(t.changeSeen, () =>hideProjects(me.hidden.includes(project) ? me.hidden.filter((p) => p !== project) : [...me.hidden, project]));
  return (
    <SidePanel open title={me.name} description={`#${me.tag} · ${t.thisDevice}`} onClose={onClose}>
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 py-4 sm:px-6">
        <section aria-label={t.name} className="flex flex-col gap-2">
          <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground"><UserRound aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />{t.name}</h3>
          {name === null ? <div><Button variant="outline" size="sm" onClick={() => setName(me.name)}>{t.rename}</Button></div>
            : <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void run(t.renameIt, () => renameDevice(name)).then((ok) => ok && setName(null)); }}>
              <Input aria-label={t.deviceName} value={name} maxLength={40} onChange={(e) => setName(e.target.value)} autoFocus />
              <Button type="submit" size="sm" disabled={!name.trim()}>{t.save}</Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => setName(null)}>{t.keep}</Button>
            </form>}
        </section>
        <section aria-label={t.hidden} className="flex flex-col gap-1">
          <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground"><Lock aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />{t.hiddenFrom}</h3>
          {manageHint && me.projects.length > 0 && <p className="text-sm text-muted-foreground">{t.onComputer}</p>}
          {me.projects.length === 0 && <p className="text-sm text-muted-foreground">{t.noProjectsYet}</p>}
          {me.projects.map((p) => (
            <label key={p.project} title={manageHint} className="flex min-h-11 items-center gap-3 text-sm sm:min-h-9">
              <input type="checkbox" className="size-4" checked={me.hidden.includes(p.project)} disabled={manageHint !== undefined} onChange={() => toggle(p.project)} /><ProjectName name={p.project} />
            </label>
          ))}
        </section>
        <section aria-label={t.managers} className="flex flex-col gap-2">
          <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground"><Bot aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />{t.managers}</h3>
          <PeerProjects projects={me.projects} onCall={onCall} here />
        </section>
      </div>
    </SidePanel>
  );
}
