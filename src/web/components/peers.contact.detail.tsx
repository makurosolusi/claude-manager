import { useEffect, useState, type ReactNode } from "react";
import { Bell, Bot, MessageSquare, TriangleAlert, UserPlus, type LucideIcon } from "lucide-react";
import { MuteControl } from "@/components/messages.mute.tsx";
import { ProjectName } from "@/components/name.mark.tsx";
import { ContactOff } from "@/components/messages.off.tsx";
import { ManageButton } from "@/components/peers.contact.card.tsx";
import { PeerProjects } from "@/components/peers.projects.tsx";
import { SidePanel } from "@/components/side.panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Fold } from "@/components/ui/fold.tsx";
import { contactOff, turnOn } from "@/lib/inbox.thread.view.ts";
import { fetchReview, type MessageSettings } from "@/lib/messages.client.ts";
import { acceptDevice, deviceLine, muteTarget, projectPatch, setBlocked, setPerms, sharesProject, unlinkDevice, type PeerContact, type PeerManager, type PermsPatch } from "@/lib/peers.client.ts";
import { PEERS_SAY } from "@/lib/peers.words.ts";

// The detail of one linked device, in the side panel (a full-screen sheet on a phone): mute, which of this
// device's projects it may see, its managers with Call, and Block / Unlink. Its name and managers are its own text: plain text only.

/** Runs one change and reloads; `what` names it for the error line ("unlink this device"). Resolves true when it worked. */
export type RunChange = (what: string, fn: () => Promise<unknown>) => Promise<boolean>;
const closeIf = (onClose: () => void) => (ok: boolean) => { if (ok) onClose(); };

export interface ContactDetailProps {
  contact: PeerContact;
  /** This device's project names, for the shared-projects ticks. */
  myProjects: string[];
  /** Projects this device hides from everyone (shown, but not tickable). */
  hidden: string[];
  now: number;
  /** Set on a paired phone: says what works there; every change but Block and Unblock is off. */
  manageHint?: string;
  run: RunChange;
  onCall: (m: PeerManager) => void;
  onClose: () => void;
}

const Section = ({ title, icon: Icon, children }: { title: string; icon: LucideIcon; children: ReactNode }) => (
  <section aria-label={title} className="flex flex-col gap-2 border-b px-4 py-4 last:border-b-0 sm:px-6">
    <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground"><Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />{title}</h3>
    {children}
  </section>
);

const CHECK_ROW = "flex min-h-11 items-center gap-3 text-sm sm:min-h-9";
const CHECK = "size-4 rounded focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

/** A permission toggle; off (with the hint as tooltip) on a phone. */
function Toggle({ label, checked, disabled, hint, onChange }: { label: ReactNode; checked: boolean; disabled?: boolean; hint?: string; onChange?: (on: boolean) => void }) {
  return (
    <label className={CHECK_ROW} title={hint}>
      <input type="checkbox" className={CHECK} checked={checked} disabled={disabled || hint !== undefined} onChange={(e) => onChange?.(e.target.checked)} />
      {label}
    </label>
  );
}

/** The side panel for one contact. */
export function ContactDetail({ contact: c, myProjects, hidden, now, manageHint, run, onCall, onClose }: ContactDetailProps) {
  const [confirm, setConfirm] = useState(false);
  const [settings, setSettings] = useState<MessageSettings | null>(null);
  // Read again whenever the contact is, which includes after each change made here.
  useEffect(() => {
    let alive = true;
    fetchReview().then((r) => { if (alive) setSettings(r.settings); }, (e: unknown) => console.warn(`person details: cannot read the message settings: ${e instanceof Error ? e.message : String(e)}`));
    return () => { alive = false; };
  }, [c]);
  const t = PEERS_SAY();
  const perm = (patch: PermsPatch) => void run(t.changePerms, () => setPerms(c.deviceId, patch));
  const kind = c.trust === "mine" ? t.yourDevice : t.friend;
  const pending = c.state === "pending";
  const description = `#${c.tag} · ${pending ? t.waitsAccept(kind) : deviceLine(c, now)}${c.via ? ` · ${t.via(c.via)}` : ""}`;
  return (
    <SidePanel open title={c.name} description={description} onClose={onClose}>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {manageHint && <p className="border-b px-4 py-3 text-sm text-muted-foreground sm:px-6">{manageHint}</p>}
        {pending && (
          <Section title={t.request} icon={UserPlus}>
            <p className="text-sm text-muted-foreground">{t.joinedInvite}</p>
            <div className="flex gap-2">
              <ManageButton size="sm" hint={manageHint} onClick={() => void run(t.acceptIt, () => acceptDevice(c.deviceId))}>{t.accept}</ManageButton>
              <ManageButton size="sm" variant="outline" hint={manageHint} onClick={() => void run(t.declineIt, () => unlinkDevice(c.deviceId)).then(closeIf(onClose))}>{t.decline}</ManageButton>
            </div>
          </Section>
        )}
        {contactOff(c, settings) && (
          <Section title={t.messages} icon={MessageSquare}>
            <ContactOff contact={c} settings={settings} hint={manageHint} onTurnOn={(l) => void run(t.messagesOn, () => turnOn(l.device, l.on))} />
          </Section>
        )}
        <Section title={t.notifications} icon={Bell}>
          <MuteControl name={c.name} mutedUntil={c.mutedUntil} now={now} hint={manageHint}
            onMute={(span) => void run(t.muteIt, () => muteTarget({ device: c.deviceId }, span))} />
          <p className="text-xs text-muted-foreground">{t.mutedMeans}</p>
        </Section>
        <Fold title={t.canSee(c.name)} className="border-b">
          <div className="flex flex-col px-4 py-2 sm:px-6">
            <Toggle label={t.seeProjects} checked={c.perms.directory} hint={manageHint} onChange={(on) => perm({ directory: on })} />
            {myProjects.length === 0 && <p className="text-sm text-muted-foreground">{t.noProjects}</p>}
            {myProjects.map((p) => hidden.includes(p)
              ? <Toggle key={p} label={t.hiddenAll(p)} checked={false} disabled />
              : <Toggle key={p} label={<ProjectName name={p} />} checked={sharesProject(c.perms, p)} hint={manageHint} onChange={() => perm(projectPatch(c.perms, p))} />)}
          </div>
        </Fold>
        <Section title={t.managers} icon={Bot}>
          {c.blocked ? <p className="text-sm text-muted-foreground">{t.blockedNothing}</p>
            : <PeerProjects projects={c.projects} onCall={pending ? undefined : onCall} />}
        </Section>
        <Section title={t.danger} icon={TriangleAlert}>
          {!c.blocked && <p className="text-sm text-muted-foreground">{t.blockMeans}</p>}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline"
              onClick={() => void run(c.blocked ? t.unblockIt : t.blockIt, () => setBlocked(c.deviceId, !c.blocked))}>{c.blocked ? t.unblock : t.block}</Button>
            {confirm
              ? <>
                <ManageButton size="sm" variant="destructive" hint={manageHint} onClick={() => void run(t.unlinkIt, () => unlinkDevice(c.deviceId)).then(closeIf(onClose))}>{t.unlinkSure}</ManageButton>
                <ManageButton size="sm" variant="ghost" onClick={() => setConfirm(false)}>{t.keep}</ManageButton>
              </>
              : <ManageButton size="sm" variant="ghost" hint={manageHint} onClick={() => setConfirm(true)}>{t.unlink}</ManageButton>}
          </div>
          {confirm && <p role="alert" className="text-sm text-muted-foreground">{t.unlinkMeans(c.name)}</p>}
        </Section>
      </div>
    </SidePanel>
  );
}
