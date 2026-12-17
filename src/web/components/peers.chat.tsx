import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { couldnt } from "@/lib/error.copy.ts";
import { fetchThread, openThread, postToThread, type PeerManager, type PeerThreadView } from "@/lib/peers.client.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";

/** How often an open thread is read again while the tab is visible. */
export const THREAD_POLL_MS = 5_000;
const TITLE_MAX = 120;
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The text box that sends as the owner (a person on this device). Peer text is never shown through it. */
function Composer({ placeholder, send, busyLabel }: { placeholder: string; send: (text: string) => Promise<void>; busyLabel: string }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!text.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await send(text);
      setText("");
    } catch (err) {
      setError(couldnt("send the message", msg(err)));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-2">
      <textarea aria-label={placeholder} value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder} rows={3}
        className="min-h-20 w-full resize-y rounded-md border border-input bg-transparent px-3 py-2 text-sm outline-hidden focus-visible:ring-[3px] focus-visible:ring-ring/50" />
      {error && <p role="alert" className="text-sm text-tone-danger-fg">{error}</p>}
      <div><Button type="submit" size="sm" disabled={busy || !text.trim()}>{busy ? busyLabel : "Send as you"}</Button></div>
    </form>
  );
}

/** A new thread with one manager: the owner writes the first message, which opens it. */
export function NewThread({ target, onOpened, onCancel }: { target: PeerManager; onOpened: (id: string) => void; onCancel: () => void }) {
  const [title, setTitle] = useState("");
  const who = target.name || target.label;
  return (
    <section aria-label="New conversation" className="flex flex-col gap-3 rounded-lg border p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-medium">New conversation with {who}</h2>
        <Button variant="ghost" size="xs" onClick={onCancel}>Cancel</Button>
      </div>
      <Input aria-label="Title (optional)" placeholder="Title (optional)" maxLength={TITLE_MAX} value={title} onChange={(e) => setTitle(e.target.value)} />
      <Composer placeholder={`Message to ${who}`} busyLabel="Opening…" send={async (text) => { onOpened((await openThread(target.handle, text, title)).thread); }} />
    </section>
  );
}

/** One thread: its messages (each labelled with who wrote it, as plain text) and a box to post as the owner. */
export function ThreadView({ id, onClose }: { id: string; onClose: () => void }) {
  const [view, setView] = useState<PeerThreadView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const load = useCallback(async () => {
    try {
      setView(await fetchThread(id));
      setError(null);
    } catch (e) {
      setError(couldnt("load this conversation", msg(e)));
    }
  }, [id]);
  useEffect(() => { setView(null); void load(); return startVisiblePoll(load, THREAD_POLL_MS); }, [load]);
  const count = view?.messages.length ?? 0;
  useEffect(() => { end.current?.scrollIntoView?.({ block: "end" }); }, [count]);
  return (
    <section aria-label="Conversation" className="flex flex-col gap-3 rounded-lg border p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="min-w-0 truncate text-sm font-medium">{view?.thread.title || "Conversation"}</h2>
        <Button variant="ghost" size="xs" onClick={onClose}>Close</Button>
      </div>
      {error && <p role="alert" className="text-sm text-tone-danger-fg">{error}</p>}
      {view?.thread.paused && <p className="text-sm text-tone-warning-fg">Paused: the managers talked 20 turns without you. Your next message resumes it.</p>}
      {view && (
        <ul className="flex max-h-96 flex-col gap-3 overflow-y-auto" aria-label="Messages">
          {view.messages.length === 0 && <li className="text-sm text-muted-foreground">No messages yet.</li>}
          {view.messages.map((m) => (
            <li key={m.id} className={m.mine ? "text-foreground" : "text-foreground/90"}>
              <p className="text-xs text-muted-foreground">{m.label} · {new Date(m.at).toLocaleString()}</p>
              {/* Text another device wrote: React text node only, never HTML. */}
              <p className="whitespace-pre-wrap break-words text-sm">{m.text}</p>
            </li>
          ))}
          <div ref={end} />
        </ul>
      )}
      <Composer placeholder="Write a message" busyLabel="Sending…" send={async (text) => { await postToThread(id, text); await load(); }} />
    </section>
  );
}
