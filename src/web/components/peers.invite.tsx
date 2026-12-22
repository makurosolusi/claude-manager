import { useMemo, useState, type FormEvent } from "react";
import { qrPath } from "@/components/telegram.qr.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { couldnt } from "@/lib/error.copy.ts";
import { clock, joinHref, JoinRefused, joinUrl, joinWithLink, makeInvite, type PeerContact } from "@/lib/peers.client.ts";

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** An invite code as a QR code (black on white: phone cameras read it reliably), the code, and the Contacts link that fills it in. */
export function InviteQr({ link }: { link: string }) {
  const qr = useMemo(() => qrPath(link), [link]);
  const href = joinHref(link);
  const fullHref = joinUrl(link, location);
  const copy = (text: string) => void navigator.clipboard?.writeText(text);
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
      <svg role="img" aria-label="Invite code as a QR code" viewBox={`0 0 ${qr.size} ${qr.size}`} shapeRendering="crispEdges" className="size-40 shrink-0 rounded-md border bg-white">
        <path d={qr.d} fill="#000" />
      </svg>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <Input readOnly aria-label="Invite code" value={link} onFocus={(e) => e.currentTarget.select()} className="font-mono" />
        <Input readOnly aria-label="Join link" value={href} onFocus={(e) => e.currentTarget.select()} className="font-mono text-xs" />
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => copy(link)}>Copy code</Button>
          <Button variant="outline" size="sm" onClick={() => copy(fullHref)}>Copy join link</Button>
        </div>
        <p className="text-xs text-muted-foreground">On the other device, open Inbox › People (or Contacts) and enter the code, or add the join link to its dashboard address.</p>
      </div>
    </div>
  );
}

/** Makes an invite code for a friend or for another device of the owner's (valid 24 h, works once), then shows it as a QR code. */
export function InvitePanel({ mine, onClose, onMade }: { mine: boolean; onClose: () => void; onMade: (made: { link: string; expiresAt: number }) => void }) {
  const [made, setMade] = useState<{ link: string; expiresAt: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const title = mine ? "Add one of my devices" : "Invite a friend";
  async function make() {
    setBusy(true);
    setError(null);
    try {
      const m = await makeInvite(mine);
      setMade(m);
      onMade(m);
    } catch (e) {
      setError(couldnt("make an invite", msg(e)));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label={title} className="flex flex-col gap-3 rounded-lg border p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-medium">{title}</h2>
        <Button variant="ghost" size="xs" onClick={onClose}>Close</Button>
      </div>
      <p className="text-sm text-muted-foreground">{mine
        ? "The device joins as yours: it may see and call everything here. Devices you add under Remotes link by themselves."
        : "A friend may only chat until you accept them and choose what they may see. The code works once and ends in 24 hours."}</p>
      {made ? <><InviteQr link={made.link} /><p className="text-xs text-muted-foreground">Ends at {clock(made.expiresAt)}.</p></>
        : <div><Button size="sm" onClick={() => void make()} disabled={busy}>{busy ? "Making…" : "Make a code"}</Button></div>}
      {error && <p role="alert" className="text-sm text-tone-danger-fg">{error}</p>}
    </section>
  );
}

export const INVITE_STEPS = ["Send this code", "They enter it", "You accept", "Say hello"] as const;
/** The same path as seen by the one who got the code. */
export const JOIN_STEPS = ["They send a code", "You enter it", "They accept", "Say hello"] as const;
export const OLD_VERSION_NOTE = "If they don't see Contacts, ask them to update to 3.30.1 or newer.";

/** The numbered path with the live step marked (1 to 4). */
export function Steps({ steps, live }: { steps: readonly string[]; live: number }) {
  return (
    <ol aria-label="Steps" className="flex flex-col gap-1 text-sm sm:flex-row sm:flex-wrap sm:gap-2">
      {steps.map((label, i) => (
        <li key={label} aria-current={i + 1 === live ? "step" : undefined}
          className={i + 1 === live ? "rounded-md bg-tone-info-bg px-2 py-1 font-medium text-tone-info-fg" : "px-2 py-1 text-muted-foreground"}>{`${i + 1} ${label}`}</li>
      ))}
    </ol>
  );
}

export interface MadeInvite { link: string; expiresAt: number; mine: boolean; /** Device ids linked when the code was made. */ known: readonly string[] }

/** Where an invite stands, from the latest list: the live step, the device that used the code, and whether it ran out unused. */
export function inviteProgress(made: MadeInvite, contacts: readonly PeerContact[], copied: boolean, now: number): { step: 1 | 2 | 3 | 4; joined: PeerContact | null; expired: boolean } {
  const trust = made.mine ? "mine" : "contact";
  const joined = contacts.find((c) => c.trust === trust && !made.known.includes(c.deviceId)) ?? null;
  if (joined) return { step: joined.state === "pending" ? 3 : 4, joined, expired: false };
  return { step: copied ? 2 : 1, joined: null, expired: now >= made.expiresAt };
}

/** What to tell the other person, in one sentence they can act on. */
export const tellSentence = (made: Pick<MadeInvite, "link" | "mine">): string =>
  `${made.mine ? "On the other computer" : "In claude-manager"}, open Inbox › People (or Contacts), choose "I have a code" (or "Join")${made.mine ? ', tick "This is one of my devices"' : ""} and paste this: ${made.link}`;

/** The invite, step by step: the code and what to say, then Accept, then Say hello. */
export function InviteSteps({ made, contacts, copied, now, onCopy, onRenew, onAccept, onHello }: {
  made: MadeInvite; contacts: readonly PeerContact[]; copied: boolean; now: number;
  onCopy: () => void; onRenew: () => void; onAccept: (device: string) => void;
  /** Absent while the new device has listed nobody to write to. */ onHello?: () => void;
}) {
  const { step, joined, expired } = inviteProgress(made, contacts, copied, now);
  const tell = tellSentence(made);
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <Steps steps={INVITE_STEPS} live={step} />
      {expired && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
          This code expired before anyone used it.
          <Button size="sm" className="min-h-11" onClick={onRenew}>Make a new code</Button>
        </div>
      )}
      {!expired && !joined && (
        // Any copy button in here counts as sending the code (InviteQr has its own two).
        <div className="flex min-w-0 flex-col gap-3" onClick={(e) => { if ((e.target as Element).closest("button")) onCopy(); }}>
          <InviteQr link={made.link} />
          <p className="text-xs text-muted-foreground">Works once. Ends at {clock(made.expiresAt)}, 24 hours after it was made.</p>
          <p className="rounded-md border bg-muted/40 px-3 py-2 text-sm break-words">{tell}</p>
          <Button size="sm" variant="outline" className="min-h-11 self-start" onClick={() => void navigator.clipboard?.writeText(tell)}>Copy this sentence</Button>
          <p className="text-xs text-muted-foreground">{OLD_VERSION_NOTE}</p>
        </div>
      )}
      {joined && step === 3 && (
        <div role="status" className="flex flex-wrap items-center gap-2 text-sm">
          <span className="min-w-0 break-all">{joined.name} entered your code.</span>
          <Button size="sm" className="min-h-11" onClick={() => onAccept(joined.deviceId)}>Accept</Button>
        </div>
      )}
      {joined && step === 4 && (
        <div role="status" className="flex flex-wrap items-center gap-2 text-sm">
          <span className="min-w-0 break-all">{joined.name} is linked.</span>
          {onHello ? <Button size="sm" className="min-h-11" onClick={onHello}>Say hello</Button>
            : <span className="text-muted-foreground">Waiting for its list of managers…</span>}
        </div>
      )}
    </div>
  );
}

/** Joins the device that made a code; `initial` comes from a `#/contacts?join=` link. */
export function JoinPanel({ onJoined, onClose, initial = "" }: { onJoined: (name: string) => void; onClose: () => void; initial?: string }) {
  const [link, setLink] = useState(initial);
  const [mine, setMine] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!link.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      onJoined((await joinWithLink(link.trim(), mine)).contact.name);
    } catch (err) {
      setError(err instanceof JoinRefused ? err.message : couldnt("join with this code", msg(err)));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label="Join with a code" className="flex flex-col gap-3 rounded-lg border p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-medium">Join with a code</h2>
        <Button variant="ghost" size="xs" onClick={onClose}>Close</Button>
      </div>
      <form onSubmit={(e) => void submit(e)} className="flex flex-wrap gap-2">
        <Input aria-label="Invite code" placeholder="cm-link:…" value={link} onChange={(e) => setLink(e.target.value)} className="min-w-0 flex-1 font-mono" />
        <Button type="submit" size="sm" disabled={busy || !link.trim()}>{busy ? "Joining…" : "Join"}</Button>
      </form>
      <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-9"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> This is one of my devices</label>
      {error && <p role="alert" className="text-sm text-tone-danger-fg">{error}</p>}
    </section>
  );
}
