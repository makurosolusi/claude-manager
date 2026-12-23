import { useState, type ReactNode } from "react";
import { DirectSwitch } from "@/components/messages.direct.tsx";
import { MuteControl } from "@/components/messages.mute.tsx";
import { ManageButton } from "@/components/peers.contact.card.tsx";
import { PeerProjects } from "@/components/peers.projects.tsx";
import { SidePanel } from "@/components/side.panel.tsx";
import { acceptDevice, deviceLine, muteTarget, projectPatch, setBlocked, setPerms, sharesProject, unlinkDevice, type PeerContact, type PeerManager, type PermsPatch } from "@/lib/peers.client.ts";

// The detail of one linked device, in the side panel (a full-screen sheet on a phone): what it may do here, which of this
// device's projects it shares, its managers with Call, and Block / Unlink. Its name and managers are its own text: plain text only.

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
  /** Set on a paired phone: every change is off, with this as the tooltip. */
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
  const perm = (patch: PermsPatch) => void run("change what this device may do", () => setPerms(c.deviceId, patch));
  const kind = c.trust === "mine" ? "Your device" : "Friend";
  const pending = c.state === "pending";
  const description = `#${c.tag} · ${pending ? `${kind} · waits for your Accept` : deviceLine(c, now)}${c.via ? ` · via ${c.via}` : ""}`;
  return (
    <SidePanel open title={c.name} description={description} onClose={onClose}>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {pending && (
          <Section title="Request">
            <p className="text-sm text-muted-foreground">This device joined with your invite. What it sends is kept unopened until you accept.</p>
            <div className="flex gap-2">
              <ManageButton size="sm" hint={manageHint} onClick={() => void run("accept this device", () => acceptDevice(c.deviceId))}>Accept</ManageButton>
              <ManageButton size="sm" variant="outline" hint={manageHint} onClick={() => void run("decline this device", () => unlinkDevice(c.deviceId)).then(closeIf(onClose))}>Decline</ManageButton>
            </div>
          </Section>
        )}
        <Section title="Permissions">
          <Toggle label="Chat with me (always)" checked disabled />
          {c.direct !== undefined && !c.blocked && !pending && <>
            <DirectSwitch label="Goes straight to your managers" checked={c.direct} hint={manageHint} onChange={(on) => perm({ direct: on })} />
            <p className="text-xs text-muted-foreground">{c.direct ? "Messages go straight to your managers; they start no work" : "Their messages wait for you"}</p>
          </>}
          <Toggle label="See my projects" checked={c.perms.directory} hint={manageHint} onChange={(on) => perm({ directory: on })} />
          <Toggle label={c.trust === "mine" ? "Message my managers (uses your tokens)" : "Reply to them automatically (message only)"}
            checked={c.perms.call} hint={manageHint} onChange={(on) => perm({ call: on })} />
          {c.trust !== "mine" && c.direct !== undefined && <p className="text-xs text-muted-foreground">Automatic replies answer only when a message does not go straight to the manager.</p>}
        </Section>
        <Section title="Notifications">
          <MuteControl name={c.name} mutedUntil={c.mutedUntil} now={now} hint={manageHint}
            onMute={(span) => void run("mute this device", () => muteTarget({ device: c.deviceId }, span))} />
          <p className="text-xs text-muted-foreground">Muted: no sound and no Telegram. Its requests still wait for you in the Inbox.</p>
        </Section>
        <Section title="Shared projects">
          {myProjects.length === 0 ? <p className="text-sm text-muted-foreground">This device has no projects with managers yet.</p> : (
            <div className="flex flex-col">
              {myProjects.map((p) => hidden.includes(p)
                ? <Toggle key={p} label={`${p} (hidden from everyone)`} checked={false} disabled />
                : <Toggle key={p} label={p} checked={sharesProject(c.perms, p)} hint={manageHint} onChange={() => perm(projectPatch(c.perms, p))} />)}
            </div>
          )}
        </Section>
        <Section title="Managers">
          {c.blocked ? <p className="text-sm text-muted-foreground">Blocked: nothing from this device reaches you.</p>
            : <PeerProjects projects={c.projects} onCall={pending ? undefined : onCall} />}
        </Section>
        <Section title="Danger zone">
          <div className="flex flex-wrap gap-2">
            <ManageButton size="sm" variant="outline" hint={manageHint}
              onClick={() => void run(c.blocked ? "unblock this device" : "block this device", () => setBlocked(c.deviceId, !c.blocked))}>{c.blocked ? "Unblock" : "Block"}</ManageButton>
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
