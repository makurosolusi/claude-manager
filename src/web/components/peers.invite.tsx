import { useMemo, useRef, useState } from "react";
import { Check, Copy, Share2 } from "lucide-react";
import { qrPath } from "@/components/telegram.qr.tsx";
import { Button } from "@/components/ui/button.tsx";
import { copyText } from "@/lib/copy.text.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { clock, contactLine, findCode, JoinRefused, joinWithLink, type PeerContact } from "@/lib/peers.client.ts";

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** What "Copy invite" puts on the clipboard. The code has its own line: an older version takes the bare code only. */
export const tellSentence = ({ link, mine }: Pick<MadeInvite, "link" | "mine">): string =>
  `${mine ? "On the other computer, open" : "Write to me in claude-manager: open"} Inbox, People, choose "I have a code"${mine ? ', tick "This is one of my devices"' : ""} and paste this:\n\n${link}`;

/** An invite: its QR code (black on white: phone cameras read it reliably) and one button. No link: this dashboard's address opens on this computer only. */
export function InviteQr({ link, mine = false }: { link: string; mine?: boolean }) {
  const qr = useMemo(() => qrPath(link), [link]);
  const [note, setNote] = useState<string | null>(null);
  const copy = async () => {
    try {
      await copyText(tellSentence({ link, mine }));
      setNote(mine ? "Copied. Paste it on the other computer." : "Copied. Send it to them in any chat.");
    } catch (e) {
      console.warn(`invite: copy failed: ${msg(e)}`);
      setNote("This browser did not copy it. Select the code and copy it yourself.");
    }
  };
  const share = async () => {
    try {
      await navigator.share({ text: tellSentence({ link, mine }) });
    } catch (e) {
      if (e instanceof Error && e.name === "AbortError") return; // closed without picking anyone
      console.warn(`invite: share failed: ${msg(e)}`);
      setNote("This browser did not share it. Copy it instead.");
    }
  };
  return (
    <div className="flex flex-col gap-4 sm:flex-row sm:items-center">
      <svg role="img" aria-label="Invite code as a QR code" viewBox={`0 0 ${qr.size} ${qr.size}`} shapeRendering="crispEdges" className="size-44 shrink-0 self-center rounded-md border bg-white">
        <path d={qr.d} fill="#000" />
      </svg>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <Button className="min-h-11 w-full sm:w-auto sm:self-start" onClick={() => void copy()}>{note?.startsWith("Copied") ? <Check aria-hidden /> : <Copy aria-hidden />}Copy invite</Button>
        {/* The phone's own share sheet; browsers have it on secure pages only. */}
        {typeof navigator.share === "function" && <Button variant="outline" className="min-h-11 w-full sm:w-auto sm:self-start" onClick={() => void share()}><Share2 aria-hidden />Share invite</Button>}
        <p role="status" className="text-sm text-muted-foreground empty:hidden">{note}</p>
        <code className="text-xs break-all text-muted-foreground select-all">{link}</code>
      </div>
    </div>
  );
}

export interface MadeInvite { link: string; expiresAt: number; mine: boolean; /** Device ids linked when the code was made. */ known: readonly string[] }

/** The device that used the code: the one that was not linked when it was made. */
export const joinedWith = (made: MadeInvite, contacts: readonly PeerContact[]): PeerContact | null =>
  contacts.find((c) => c.trust === (made.mine ? "mine" : "contact") && !made.known.includes(c.deviceId)) ?? null;

/** "14:05", or "14:05 tomorrow": a code lives 24 hours, so the time alone would read as now. */
const until = (at: number, now: number): string => `${clock(at)}${new Date(at).toDateString() === new Date(now).toDateString() ? "" : " tomorrow"}`;

/** An open invite and what became of it. Once they are in, their chat opens by itself (inbox.people.tsx); only a server that still asks for Accept stops here. */
export function InvitePanel({ made, contacts, now, onRenew, onAccept }: {
  made: MadeInvite; contacts: readonly PeerContact[]; now: number; onRenew: () => void; onAccept: (device: string) => void;
}) {
  const joined = joinedWith(made, contacts);
  if (joined) {
    return (
      <div role="status" className="flex flex-col items-start gap-3 text-sm">
        <span className="[overflow-wrap:anywhere]">{joined.state === "pending" ? contactLine(joined) : `${joined.name} joined with your code.`}</span>
        {joined.state === "pending" && <Button className="min-h-11" onClick={() => onAccept(joined.deviceId)}>Accept</Button>}
      </div>
    );
  }
  if (now >= made.expiresAt) {
    return (
      <div role="alert" className="flex flex-col items-start gap-3 text-sm">
        This code expired before anyone used it.
        <Button className="min-h-11" onClick={onRenew}>Make a new code</Button>
      </div>
    );
  }
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <InviteQr link={made.link} mine={made.mine} />
      <div className="flex flex-col gap-1 text-sm">
        <p role="status" className="flex items-center gap-2 font-medium"><span aria-hidden className="size-2 shrink-0 rounded-full bg-tone-info motion-safe:animate-pulse" />{made.mine ? "Waiting for it to join" : "Waiting for them to join"}</p>
        <p className="text-muted-foreground">Works once, until {until(made.expiresAt, now)}. Your chat opens here as soon as they join.</p>
      </div>
    </div>
  );
}

const NO_CODE = "There is no code in this text. Paste the whole message they sent you.";

/**
 * Joins the device that made a code. Pasting is enough: whatever holds a code joins. `initial` comes from a `?join=` link, which
 * anybody can write, so that one waits for the owner's Join.
 */
export function JoinPanel({ onJoined, initial = "" }: { onJoined: (contact: { deviceId: string; name: string }) => void; initial?: string }) {
  const [text, setText] = useState(initial);
  const [mine, setMine] = useState(false);
  const [error, setError] = useState<{ text: string; final: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const tried = useRef<string | null>(null);
  const code = findCode(text);
  const join = async (link: string) => {
    tried.current = link;
    setBusy(true);
    setError(null);
    try {
      onJoined((await joinWithLink(link, mine)).contact);
    } catch (err) {
      setError(err instanceof JoinRefused ? { text: err.message, final: err.final } : { text: couldnt("join with this code", msg(err)), final: false });
    } finally {
      setBusy(false);
    }
  };
  const write = (next: string) => {
    setText(next);
    const found = findCode(next);
    if (found === tried.current) return; // the same code, with other words around it
    tried.current = null;
    setError(null);
    if (found) void join(found);
  };
  return (
    <section aria-label="Join with a code" className="flex flex-col gap-3">
      <p className="text-sm">Paste the message they sent you. You are connected as soon as you paste it.</p>
      {/* Before the box, because pasting already joins. */}
      <label className="flex min-h-11 items-center gap-2 text-sm sm:min-h-9"><input type="checkbox" className="size-4" checked={mine} disabled={busy} onChange={(e) => setMine(e.target.checked)} /> This is one of my devices</label>
      <textarea autoFocus aria-label="Message with the invite code" placeholder="Paste here" rows={4} value={text} readOnly={busy} onChange={(e) => write(e.target.value)} spellCheck={false}
        className="focus-ring w-full resize-none rounded-md border border-input bg-transparent px-3 py-2 text-base [overflow-wrap:anywhere] sm:text-sm" />
      {busy ? <p role="status" className="text-sm text-muted-foreground">Connecting…</p>
        : error ? <p role="alert" className="text-sm text-tone-danger-fg">{error.text}</p>
        : text.trim() && !code && <p role="status" className="text-sm text-muted-foreground">{NO_CODE}</p>}
      {code && !busy && !error?.final && <Button className="min-h-11 self-start" onClick={() => void join(code)}>{error ? "Try again" : "Join"}</Button>}
    </section>
  );
}
