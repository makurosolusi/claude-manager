import { useEffect, useState, type ReactNode } from "react";
import { MuteControl } from "@/components/messages.mute.tsx";
import { ContactOff } from "@/components/messages.off.tsx";
import { ManageButton } from "@/components/peers.contact.card.tsx";
import { PeerProjects } from "@/components/peers.projects.tsx";
import { SidePanel } from "@/components/side.panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Fold } from "@/components/ui/fold.tsx";
import { contactOff, turnOn } from "@/lib/inbox.thread.view.ts";
import { fetchReview, type MessageSettings } from "@/lib/messages.client.ts";
import { acceptDevice, deviceLine, muteTarget, projectPatch, setBlocked, setPerms, sharesProject, unlinkDevice, type PeerContact, type PeerManager, type PermsPatch } from "@/lib/peers.client.ts";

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

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section aria-label={title} className="flex flex-col gap-2 border-b px-4 py-4 last:border-b-0 sm:px-6">
    <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h3>
    {children}
  </section>
);

const CHECK_ROW = "flex min-h-11 items-center gap-3 text-sm sm:min-h-9";
const CHECK = "size-4 rounded focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

/** A permission toggle; off (with the hint as tooltip) on a phone. */
function Toggle({ label, checked, disabled, hint, onChange }: { label: string; checked: boolean; disabled?: boolean; hint?: string; onChange?: (on: boolean) => void }) {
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
  const perm = (patch: PermsPatch) => void run("change what this device may do", () => setPerms(c.deviceId, patch));
  const kind = c.trust === "mine" ? "Your device" : "Friend";
  const pending = c.state === "pending";
  const description = `#${c.tag} · ${pending ? `${kind} · waits for your Accept` : deviceLine(c, now)}${c.via ? ` · via ${c.via}` : ""}`;
  return (
    <SidePanel open title={c.name} description={description} onClose={onClose}>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {manageHint && <p className="border-b px-4 py-3 text-sm text-muted-foreground sm:px-6">{manageHint}</p>}
        {pending && (
          <Section title="Request">
            <p className="text-sm text-muted-foreground">This device joined with your invite. What it sends is kept unopened until you accept.</p>
            <div className="flex gap-2">
              <ManageButton size="sm" hint={manageHint} onClick={() => void run("accept this device", () => acceptDevice(c.deviceId))}>Accept</ManageButton>
              <ManageButton size="sm" variant="outline" hint={manageHint} onClick={() => void run("decline this device", () => unlinkDevice(c.deviceId)).then(closeIf(onClose))}>Decline</ManageButton>
            </div>
          </Section>
        )}
        {contactOff(c, settings) && (
          <Section title="Messages">
            <ContactOff contact={c} settings={settings} hint={manageHint} onTurnOn={(l) => void run("turn their messages on", () => turnOn(l.device, l.on))} />
          </Section>
        )}
        <Section title="Notifications">
          <MuteControl name={c.name} mutedUntil={c.mutedUntil} now={now} hint={manageHint}
            onMute={(span) => void run("mute this device", () => muteTarget({ device: c.deviceId }, span))} />
          <p className="text-xs text-muted-foreground">Muted: no sound and no Telegram. Its requests still wait for you in the Inbox.</p>
        </Section>
        <Fold title={`What ${c.name} can see`} className="border-b">
          <div className="flex flex-col px-4 py-2 sm:px-6">
            <Toggle label="See my projects" checked={c.perms.directory} hint={manageHint} onChange={(on) => perm({ directory: on })} />
            {myProjects.length === 0 && <p className="text-sm text-muted-foreground">This device has no projects with managers yet.</p>}
            {myProjects.map((p) => hidden.includes(p)
              ? <Toggle key={p} label={`${p} (hidden from everyone)`} checked={false} disabled />
              : <Toggle key={p} label={p} checked={sharesProject(c.perms, p)} hint={manageHint} onChange={() => perm(projectPatch(c.perms, p))} />)}
          </div>
        </Fold>
        <Section title="Managers">
          {c.blocked ? <p className="text-sm text-muted-foreground">Blocked: nothing from this device reaches you.</p>
            : <PeerProjects projects={c.projects} onCall={pending ? undefined : onCall} />}
        </Section>
        <Section title="Danger zone">
          {!c.blocked && <p className="text-sm text-muted-foreground">Block: nothing they write reaches you, and their waiting messages are turned away. You can unblock them later.</p>}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline"
              onClick={() => void run(c.blocked ? "unblock this device" : "block this device", () => setBlocked(c.deviceId, !c.blocked))}>{c.blocked ? "Unblock" : "Block"}</Button>
            {confirm
              ? <>
                <ManageButton size="sm" variant="destructive" hint={manageHint} onClick={() => void run("unlink this device", () => unlinkDevice(c.deviceId)).then(closeIf(onClose))}>Unlink for sure</ManageButton>
                <ManageButton size="sm" variant="ghost" onClick={() => setConfirm(false)}>Keep</ManageButton>
              </>
              : <ManageButton size="sm" variant="ghost" hint={manageHint} onClick={() => setConfirm(true)}>Unlink</ManageButton>}
          </div>
          {confirm && <p role="alert" className="text-sm text-muted-foreground">Unlinking removes {c.name} here. It needs a new invite to link again.</p>}
        </Section>
      </div>
    </SidePanel>
  );
}
