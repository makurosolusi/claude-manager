import { useMemo, useState, type FormEvent } from "react";
import { qrPath } from "@/components/telegram.qr.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { couldnt } from "@/lib/error.copy.ts";
import { clock, joinHref, JoinRefused, joinUrl, joinWithLink, makeInvite } from "@/lib/peers.client.ts";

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
        <p className="text-xs text-muted-foreground">On the other device, open Contacts and choose Add device › Join, or add the join link to its dashboard address.</p>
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
