import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { couldnt } from "@/lib/error.copy.ts";
import { PEER_FILE_ACCEPT, PEER_FILE_MAX, PeerFileBlock, postWithFile, readPeerFile, type PeerFileUpload, type PeerFileView } from "@/components/peers.chat.file.tsx";
import { openThread, PEERS_PATH, type PeerManager, type PeerThreadView } from "@/lib/peers.client.ts";
import { apiJson } from "@/lib/workspace.files.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";

/** How often an open thread is read again while the tab is visible. */
export const THREAD_POLL_MS = 5_000;
const TITLE_MAX = 120;
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** How far one of the owner's messages got (server: peers.receipts.ts deliveryOf). */
export interface DeliveryView { state: "queued" | "sent" | "delivered" | "review" | "read" | "declined" | "failed"; retry?: number; needsNewer?: boolean; reason?: string }
/** A message still only "sent" after this long, to a device that never sent a receipt, gets the version hint. */
export const RECEIPT_HINT_AFTER_MS = 60_000;
export const NEEDS_NEWER = "Needs 3.28+ on their side";
/** The thread as the server sends it: each of the owner's messages carries its delivery (null for older ones). */
type TickedView = Omit<PeerThreadView, "messages"> & { more?: boolean; messages: (PeerThreadView["messages"][number] & { delivery?: DeliveryView | null; file?: PeerFileView | null })[] };
/** Messages one page of the thread view holds (server: peers.api.ts THREAD_PAGE); "Load older" asks for one more page. */
export const THREAD_PAGE = 100;
const fetchThreadPage = (id: string, limit: number) => apiJson<TickedView>("GET", `${PEERS_PATH}/threads/${encodeURIComponent(id)}?limit=${limit}`);

/** The tick line under one of the owner's messages. A friend's message in review says so, never "delivered". */
export function tickText(d: DeliveryView, age: number): string {
  switch (d.state) {
    case "queued": return d.retry ? `Waiting to send (retry ${d.retry})` : "Waiting to send";
    case "sent": return d.needsNewer && age > RECEIPT_HINT_AFTER_MS ? `✓ sent · ${NEEDS_NEWER}` : "✓ sent";
    case "delivered": return "✓✓ delivered";
    case "review": return "In review";
    case "read": return "Read";
    case "declined": return "Declined";
    case "failed": return d.reason ? `Not delivered: ${d.reason}` : "Not delivered";
  }
}

/** The text box that sends as the owner (a person on this device). Peer text is never shown through it. */
function Composer({ placeholder, send, busyLabel, allowFile = false }: { placeholder: string; send: (text: string, file?: PeerFileUpload) => Promise<void>; busyLabel: string; allowFile?: boolean }) {
  const [text, setText] = useState("");
  const [file, setFile] = useState<PeerFileUpload | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if ((!text.trim() && !file) || busy) return;
    setBusy(true);
    setError(null);
    try {
      await send(text, file ?? undefined);
      setText("");
      setFile(null);
    } catch (err) {
      setError(couldnt("send the message", msg(err)));
    } finally {
      setBusy(false);
    }
  }
  async function pick(f: File | undefined) {
    if (!f) return;
    try {
      setFile(await readPeerFile(f));
      setError(null);
    } catch (err) {
      setError(couldnt(`attach ${f.name}`, msg(err)));
    }
  }
  return (
    <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-2">
      <textarea aria-label={placeholder} value={text} onChange={(e) => setText(e.target.value)} placeholder={placeholder} rows={3}
        className="min-h-20 w-full resize-y rounded-md border border-input bg-transparent px-3 py-2 text-sm outline-hidden focus-visible:ring-[3px] focus-visible:ring-ring/50" />
      {error && <p role="alert" className="text-sm text-tone-danger-fg">{error}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={busy || (!text.trim() && !file)}>{busy ? busyLabel : "Send as you"}</Button>
        {allowFile && <>
          <input ref={picker} type="file" accept={PEER_FILE_ACCEPT} hidden aria-label="Attach a file" onChange={(e) => { void pick(e.target.files?.[0]); e.target.value = ""; }} />
          <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => picker.current?.click()}>Attach file</Button>
          {file && <span className="flex items-center gap-1 text-xs text-muted-foreground">{file.name}<Button type="button" size="xs" variant="ghost" onClick={() => setFile(null)}>Remove</Button></span>}
          <span className="text-xs text-muted-foreground">png, jpg, txt, md or json, up to {PEER_FILE_MAX / 1024} KiB</span>
        </>}
      </div>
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
  const [view, setView] = useState<TickedView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [limit, setLimit] = useState(THREAD_PAGE);
  const end = useRef<HTMLDivElement>(null);
  const load = useCallback(async () => {
    try {
      setView(await fetchThreadPage(id, limit));
      setError(null);
    } catch (e) {
      setError(couldnt("load this conversation", msg(e)));
    }
  }, [id, limit]);
  useEffect(() => setLimit(THREAD_PAGE), [id]);
  useEffect(() => { void load(); return startVisiblePoll(load, THREAD_POLL_MS); }, [load]);
  useEffect(() => setView(null), [id]);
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
          {view.more && <li><Button variant="ghost" size="xs" onClick={() => setLimit((n) => n + THREAD_PAGE)}>Load older</Button></li>}
          {view.messages.length === 0 && <li className="text-sm text-muted-foreground">No messages yet.</li>}
          {view.messages.map((m) => (
            <li key={m.id} className={m.mine ? "text-foreground" : "text-foreground/90"}>
              <p className="text-xs text-muted-foreground">{m.label} · {new Date(m.at).toLocaleString()}</p>
              {/* Text another device wrote: React text node only, never HTML. */}
              <p className="whitespace-pre-wrap break-words text-sm">{m.text}</p>
              {m.file && <PeerFileBlock file={m.file} />}
              {m.mine && m.delivery && <p className="text-xs text-muted-foreground" aria-label="Delivery">{tickText(m.delivery, Date.now() - m.at)}</p>}
            </li>
          ))}
          <div ref={end} />
        </ul>
      )}
      <Composer placeholder="Write a message" busyLabel="Sending…" allowFile send={async (text, file) => { await postWithFile(id, text, file); await load(); }} />
    </section>
  );
}
