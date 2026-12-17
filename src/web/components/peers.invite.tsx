import { useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { couldnt } from "@/lib/error.copy.ts";
import { joinWithLink, makeInvite } from "@/lib/peers.client.ts";

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Makes an invite code to give to another device (valid 24 h, works once). */
export function InvitePanel({ onClose }: { onClose: () => void }) {
  const [mine, setMine] = useState(false);
  const [made, setMade] = useState<{ link: string; expiresAt: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function make() {
    setBusy(true);
    setError(null);
    try {
      setMade(await makeInvite(mine));
    } catch (e) {
      setError(couldnt("make an invite", msg(e)));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label="Invite a device" className="flex flex-col gap-3 rounded-lg border p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-medium">Invite a device</h2>
        <Button variant="ghost" size="xs" onClick={onClose}>Close</Button>
      </div>
      <p className="text-sm text-muted-foreground">Make a code, then paste it on the other device under Contacts › Join with a code (or run <code>claude-manager peers join &lt;code&gt;</code> there). It works once and ends in 24 hours.</p>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} disabled={made !== null} /> This is another device of mine</label>
      {made ? (
        <div className="flex flex-col gap-1.5">
          <Input readOnly aria-label="Invite code" value={made.link} onFocus={(e) => e.currentTarget.select()} className="font-mono" />
          <p className="text-xs text-muted-foreground">Valid until {new Date(made.expiresAt).toLocaleString()}.</p>
          <div><Button variant="outline" size="sm" onClick={() => void navigator.clipboard?.writeText(made.link)}>Copy code</Button></div>
        </div>
      ) : <div><Button size="sm" onClick={() => void make()} disabled={busy}>{busy ? "Making…" : "Make a code"}</Button></div>}
      {error && <p role="alert" className="text-sm text-tone-danger-fg">{error}</p>}
    </section>
  );
}

/** Joins the device that made a code. */
export function JoinPanel({ onJoined, onClose }: { onJoined: (name: string) => void; onClose: () => void }) {
  const [link, setLink] = useState("");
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
      setError(couldnt("join with this code", msg(err)));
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
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> This is one of my devices</label>
      {error && <p role="alert" className="text-sm text-tone-danger-fg">{error}</p>}
    </section>
  );
}
