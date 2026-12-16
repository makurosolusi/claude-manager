import { useCallback, useEffect, useId, useState } from "react";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { actOnItem, FEEDBACK_POLL_MS, getInbox, inboxFailureText, type InboxAction, type InboxItem } from "@/lib/feedback.client.ts";
import { plural } from "@/lib/format.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";

// Settings › Feedback › Inbox: the reports for the projects of this computer (the server filters them by the reader token).
// Take marks one as yours, Release gives it back, Resolve closes it with an optional note. The list re-reads while the tab is
// visible, so what a colleague took shows up without a reload.

const BTN = "max-sm:min-h-11";
const NOTE_MAX = 500;
export const STATUS_FILTERS = [{ value: "", label: "All" }, { value: "new", label: "New" }, { value: "claimed", label: "Taken" }, { value: "done", label: "Done" }] as const;
const STATUS_TEXT: Record<string, string> = { new: "New", claimed: "Taken", done: "Done" };
type Note = { tone: "success" | "danger" | "warning" | "info"; text: string } | null;

const statusText = (s: string) => STATUS_TEXT[s] ?? s;

/** One report: what it is, where from, who holds it, and the actions that fit its status. */
export function InboxRow({ item, busy, onAct }: { item: InboxItem; busy: boolean; onAct: (item: InboxItem, action: InboxAction, note?: string) => void }) {
  const [resolving, setResolving] = useState(false);
  const noteId = useId();
  const [note, setNote] = useState("");
  const open = item.status !== "done";
  return (
    <li className="flex flex-col gap-2 border-b border-border px-4 py-3 last:border-b-0">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline">{item.kind}</Badge>
        <span className="min-w-0 flex-1 break-words text-sm font-medium">{item.title}</span>
        <span className="text-xs text-muted-foreground">{statusText(item.status)}{item.claimedBy ? ` by ${item.claimedBy}` : ""}</span>
      </div>
      <p className="text-xs text-muted-foreground">
        {[item.project || "no project", item.machine, item.count > 1 ? `${item.count} times` : null, item.labels.join(", ") || null].filter(Boolean).join(" · ")}
      </p>
      {open && !resolving && (
        <div className="flex flex-wrap gap-2">
          {item.status === "new" && <Button type="button" size="sm" className={BTN} disabled={busy} onClick={() => onAct(item, "take")}>Take</Button>}
          {item.status === "claimed" && <Button type="button" size="sm" variant="outline" className={BTN} disabled={busy} onClick={() => onAct(item, "release")}>Release</Button>}
          <Button type="button" size="sm" variant="outline" className={BTN} disabled={busy} onClick={() => setResolving(true)}>Resolve</Button>
        </div>
      )}
      {open && resolving && (
        <form className="flex flex-col gap-2 sm:flex-row" onSubmit={(e) => { e.preventDefault(); onAct(item, "resolve", note.trim()); setResolving(false); setNote(""); }}>
          <label htmlFor={noteId} className="sr-only">Note (optional)</label>
          <Input id={noteId} value={note} maxLength={NOTE_MAX} placeholder="Note (optional)" onChange={(e) => setNote(e.target.value)} />
          <div className="flex shrink-0 gap-2">
            <Button type="submit" size="sm" className={BTN} disabled={busy}>Resolve</Button>
            <Button type="button" size="sm" variant="outline" className={BTN} onClick={() => setResolving(false)}>Cancel</Button>
          </div>
        </form>
      )}
    </li>
  );
}

/** The list with its empty text. */
export function InboxList({ items, busyId, onAct }: { items: InboxItem[]; busyId: number | null; onAct: (item: InboxItem, action: InboxAction, note?: string) => void }) {
  if (!items.length) return <p role="status" className="px-4 py-3 text-sm text-muted-foreground">No reports here.</p>;
  return <ul aria-label="Feedback inbox" className="flex flex-col">{items.map((i) => <InboxRow key={i.id} item={i} busy={busyId === i.id} onAct={onAct} />)}</ul>;
}

/** The inbox with a status filter. Without a reader token it only says how to get one: nothing is asked or blocked. */
export function FeedbackInbox({ readerSet, disabled }: { readerSet: boolean; disabled: boolean }) {
  const [status, setStatus] = useState("");
  const [items, setItems] = useState<InboxItem[] | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [note, setNote] = useState<Note>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!readerSet) return;
    const ctrl = new AbortController();
    const load = () => getInbox(status, ctrl.signal).then(
      (list) => { setItems(list); setError(null); },
      (err: unknown) => { if (!ctrl.signal.aborted) setError(inboxFailureText(err)); },
    );
    void load();
    const stop = startVisiblePoll(load, FEEDBACK_POLL_MS);
    return () => { stop(); ctrl.abort(); };
  }, [readerSet, status, tick]);
  const act = useCallback(async (item: InboxItem, action: InboxAction, text?: string) => {
    setBusyId(item.id);
    setNote(null);
    try {
      await actOnItem(item.id, action, text);
      setNote({ tone: "success", text: action === "take" ? "Taken. It is yours now." : action === "release" ? "Released." : "Resolved." });
    } catch (err) {
      setNote({ tone: "danger", text: inboxFailureText(err) });
    } finally {
      setBusyId(null);
      setTick((t) => t + 1);
    }
  }, []);
  if (!readerSet) return <p className="text-sm text-muted-foreground">Add a reader token above to see the reports for this computer's projects. You don't need one to send reports.</p>;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter by status">
        {STATUS_FILTERS.map((f) => (
          <Button key={f.value} type="button" size="sm" variant={f.value === status ? "default" : "outline"} className={BTN} aria-pressed={f.value === status} onClick={() => setStatus(f.value)}>{f.label}</Button>
        ))}
        <Button type="button" size="sm" variant="ghost" className={BTN} onClick={() => setTick((t) => t + 1)}>Refresh</Button>
        {items && <span className="text-xs text-muted-foreground">{plural(items.length, "report")}</span>}
      </div>
      {note && <NoticeBar tone={note.tone} onClose={() => setNote(null)}>{note.text}</NoticeBar>}
      {error && <p role="alert" className="text-sm text-tone-danger-fg">Couldn't load the inbox. {error}</p>}
      {!items && !error && <p role="status" className="text-sm text-muted-foreground">Loading…</p>}
      {items && <div className={disabled ? "pointer-events-none opacity-60" : ""}><InboxList items={items} busyId={busyId} onAct={act} /></div>}
    </div>
  );
}
