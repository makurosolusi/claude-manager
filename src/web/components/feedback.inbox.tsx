import { useCallback, useEffect, useId, useState, type ReactNode } from "react";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { ApiWriteError } from "@/lib/api.write.ts";
import { cn } from "@/lib/cn.ts";
import { SELECTED_BUTTON } from "@/lib/selected.style.ts";
import {
  actOnItem, askManager, FEEDBACK_POLL_MS, getInbox, getItem, inboxFailureText, type InboxAction, type InboxDetail, type InboxItem, type InboxRow as FeedbackRow,
} from "@/lib/feedback.client.ts";
import { fmtDuration, plural } from "@/lib/format.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";
import { settingsHref } from "@/lib/settings.routes.ts";

// Inbox › Feedback: the reports for the projects of this computer (the server filters them by the reader token and adds the
// folder, its manager and any ask). Ask manager comes first: the owner talks it over with the manager before anything is taken.
// Take marks one as yours, Release gives it back, Resolve closes it with an optional note, Details shows the text as plain text.
// The list re-reads while the tab is visible, so what a colleague took shows up without a reload.

const BTN = "max-sm:min-h-11";
const NOTE_MAX = 500;
const SHORT_SHA = 7;
const NO_MANAGER = "no-manager";
const NO_FOLDER ="No project folder";
export const STATUS_FILTERS = [{ value: "new", label: "New" }, { value: "claimed", label: "Taken" }, { value: "done", label: "Done" }, { value: "", label: "All" }] as const;
export const DEFAULT_STATUS = "new";
/** Where the reader token is set. */
export const FEEDBACK_SETTINGS_HREF = settingsHref("feedback");
const STATUS_TEXT: Record<string, string> = { new: "New", claimed: "Taken", done: "Done" };
type Note = { tone: "success" | "danger" | "warning" | "info"; text: string } | null;
type OnAct = (item: InboxItem, action: InboxAction, note?: string) => void;

const statusText = (s: string) => STATUS_TEXT[s] ?? s;
export const chatHref = (managerId: string) => `#/workspace?chat=${encodeURIComponent(managerId)}`;
const managerName = (row: FeedbackRow) => row.place?.managerName ?? "the manager";
const linkBtn = cn(buttonVariants({ variant: "link", size: "sm" }), "min-h-11 px-1 sm:min-h-0");

/** "Fixed in T-12 (abc1234)" and the resolve note for a linked task that is done with commits, or null. */
export function fixOf(row: FeedbackRow): { label: string; note: string } | null {
  const task = row.asked?.task;
  const sha = task?.commits[0];
  if (!task || task.status !== "done" || !sha) return null;
  return { label: `Fixed in T-${task.id} (${sha.slice(0, SHORT_SHA)})`, note: `Fixed in T-${task.id}, commit ${sha.slice(0, SHORT_SHA)}` };
}

/** Body, repeats and comments of one report. Every text was written by others, so it is shown as plain text only. */
export function DetailView({ detail }: { detail: InboxDetail }) {
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-md border border-border bg-muted/30 p-3 text-sm">
      <p className="whitespace-pre-wrap break-words">{detail.body}</p>
      {detail.note && <p className="break-words text-xs text-muted-foreground">Resolve note: {detail.note}</p>}
      {detail.occurrences.length > 1 && (
        <section aria-label="Repeats" className="flex flex-col gap-1">
          <h4 className="text-xs font-medium">Repeats ({detail.occurrences.length})</h4>
          {detail.occurrences.map((o) => <p key={`${o.createdAt}-${o.cmVersion}`} className="whitespace-pre-wrap break-words text-xs text-muted-foreground">v{o.cmVersion}: {o.body}</p>)}
        </section>
      )}
      {detail.comments.length > 0 && (
        <section aria-label="Comments" className="flex flex-col gap-1">
          <h4 className="text-xs font-medium">Comments ({detail.comments.length})</h4>
          {detail.comments.map((c) => <p key={`${c.createdAt}-${c.author}`} className="whitespace-pre-wrap break-words text-xs text-muted-foreground">{c.author}: {c.body}</p>)}
        </section>
      )}
    </div>
  );
}

/** One report: what it is, who holds it, and the actions that fit it: Ask manager, then Take / Release, Resolve, Details. */
export function InboxRow({ item, busy, onAct, onAsked, now = Date.now() }: { item: FeedbackRow; busy: boolean; onAct: OnAct; onAsked?: () => void; now?: number }) {
  const [resolving, setResolving] = useState(false);
  const [note, setNote] = useState("");
  const [asking, setAsking] = useState(false);
  const [notice, setNotice] = useState<Note>(null);
  const [details, setDetails] = useState(false);
  const [detail, setDetail] = useState<InboxDetail | string | null>(null);
  const noteId = useId();
  const open = item.status !== "done";
  const fix = fixOf(item);
  const name = managerName(item);
  const asked = item.asked;
  const chat = asked?.managerId ?? item.place?.managerId ?? null;

  useEffect(() => {
    if (!details) return;
    const ctrl = new AbortController();
    getItem(item.id, ctrl.signal).then(setDetail, (err: unknown) => { if (!ctrl.signal.aborted) setDetail(inboxFailureText(err)); });
    return () => ctrl.abort();
  }, [details, item.id]);

  async function ask() {
    setAsking(true);
    setNotice(null);
    try {
      const r = await askManager(item.id);
      setNotice({ tone: "success", text: `Sent to ${r.managerName ?? name}.` });
      onAsked?.();
    } catch (err) {
      const folder = item.place?.folder;
      setNotice({ tone: "danger", text: err instanceof ApiWriteError && err.code === NO_MANAGER ? `No manager is running${folder ? ` in ${folder}` : ""}. Start a manager there, then ask again.` : inboxFailureText(err) });
    } finally {
      setAsking(false);
    }
  }
  return (
    <li className="flex min-w-0 flex-col gap-2 border-b border-border px-4 py-3 last:border-b-0">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline">{item.kind}</Badge>
        <span className="min-w-0 flex-1 break-words text-sm font-medium">{item.title}</span>
        <span className="text-xs text-muted-foreground">{statusText(item.status)}{item.claimedBy ? ` by ${item.claimedBy}` : ""}</span>
      </div>
      <p className="break-words text-xs text-muted-foreground">
        {[item.project || "no project", item.machine, item.count > 1 ? `${item.count} times` : null, item.labels.join(", ") || null].filter(Boolean).join(" · ")}
      </p>
      {asked && (
        <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          <span>Asked {name} {fmtDuration(Math.max(0, now - asked.at))} ago</span>
          <a href={chatHref(asked.managerId)} className={linkBtn}>Open chat</a>
        </p>
      )}
      {fix && open && (
        <p className="flex flex-wrap items-center gap-x-2 text-sm">
          <span>{fix.label}</span>
          <Button type="button" size="sm" className={BTN} disabled={busy} onClick={() => onAct(item, "resolve", fix.note)}>Resolve with this</Button>
        </p>
      )}
      {open && !resolving && (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" className={BTN} disabled={busy || asking} onClick={() => void ask()}>{asked ? "Ask again" : "Ask manager"}</Button>
          {item.status === "new" && <Button type="button" size="sm" variant="outline" className={BTN} disabled={busy} onClick={() => onAct(item, "take")}>Take</Button>}
          {item.status === "claimed" && <Button type="button" size="sm" variant="outline" className={BTN} disabled={busy} onClick={() => onAct(item, "release")}>Release</Button>}
          <Button type="button" size="sm" variant="outline" className={BTN} disabled={busy} onClick={() => setResolving(true)}>Resolve</Button>
          <Button type="button" size="sm" variant="ghost" className={BTN} aria-expanded={details} onClick={() => setDetails((d) => !d)}>Details</Button>
        </div>
      )}
      {!open && <div><Button type="button" size="sm" variant="ghost" className={BTN} aria-expanded={details} onClick={() => setDetails((d) => !d)}>Details</Button></div>}
      {notice && (
        <NoticeBar tone={notice.tone} onClose={() => setNotice(null)}>
          {notice.text}{notice.tone === "success" && chat && <> <a href={chatHref(chat)} className="underline">Open the chat</a></>}
        </NoticeBar>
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
      {details && (detail === null ? <p role="status" className="text-xs text-muted-foreground">Loading…</p>
        : typeof detail === "string" ? <p role="alert" className="text-xs text-tone-danger-fg">Couldn't load the details. {detail}</p>
        : <DetailView detail={detail} />)}
    </li>
  );
}

/** The reports of one project folder with its manager chip. */
function Group({ folder, manager, children }: { folder: string; manager: { id: string; name: string | null } | null; children: ReactNode }) {
  return (
    <section aria-label={folder} className="min-w-0 rounded-lg border border-border">
      <header className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2">
        <h3 className="min-w-0 break-words text-sm font-semibold">{folder}</h3>
        {manager
          ? <a href={chatHref(manager.id)} className={cn(buttonVariants({ variant: "outline", size: "sm" }), "min-h-11 sm:min-h-0")}>Manager: {manager.name ?? "open chat"}</a>
          : <span className="text-xs text-muted-foreground">No manager running</span>}
      </header>
      <ul className="flex flex-col">{children}</ul>
    </section>
  );
}

/** Reports grouped by project folder, each group with the manager that owns it. */
export function InboxList({ items, busyId, onAct, onAsked }: { items: FeedbackRow[]; busyId: number | null; onAct: OnAct; onAsked?: () => void }) {
  if (!items.length) return <p role="status" className="px-4 py-3 text-sm text-muted-foreground">No reports here.</p>;
  const groups = new Map<string, FeedbackRow[]>();
  for (const i of items) groups.set(i.place?.folder ?? NO_FOLDER, [...(groups.get(i.place?.folder ?? NO_FOLDER) ?? []), i]);
  return (
    <div aria-label="Feedback inbox" className="flex flex-col gap-3">
      {[...groups].map(([folder, rows]) => {
        const p = rows.find((r) => r.place?.managerId)?.place;
        return (
          <Group key={folder} folder={folder} manager={p?.managerId ? { id: p.managerId, name: p.managerName } : null}>
            {rows.map((i) => <InboxRow key={i.id} item={i} busy={busyId === i.id} onAct={onAct} onAsked={onAsked} />)}
          </Group>
        );
      })}
    </div>
  );
}

/** The reports of one status, re-read while the tab is visible, with the take, release and resolve actions. */
export function useReports(readerSet: boolean) {
  const [status, setStatus] = useState<string>(DEFAULT_STATUS);
  const [items, setItems] = useState<FeedbackRow[] | undefined>(undefined);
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
  const refresh = useCallback(() => setTick((t) => t + 1), []);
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
      refresh();
    }
  }, [refresh]);
  return { status, setStatus, items, error, busyId, note, setNote, act, refresh };
}

/** The status buttons, Refresh and the report count. */
export function StatusFilter({ status, setStatus, refresh, items }: Pick<ReturnType<typeof useReports>, "status" | "setStatus" | "refresh" | "items">) {
  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Filter by status">
      {STATUS_FILTERS.map((f) => (
        <Button key={f.label} type="button" size="sm" variant="outline" className={cn(BTN, f.value === status && SELECTED_BUTTON)} aria-pressed={f.value === status} onClick={() => setStatus(f.value)}>{f.label}</Button>
      ))}
      <Button type="button" size="sm" variant="ghost" className={BTN} onClick={refresh}>Refresh</Button>
      {items && <span className="text-xs text-muted-foreground">{plural(items.length, "report")}</span>}
    </div>
  );
}

/** Shown without a reader token: it only says how to get one, nothing is asked or blocked. */
export function NoReader() {
  return (
    <p className="text-sm text-muted-foreground">
      No reader token is saved, so there is no inbox to show. <a href={FEEDBACK_SETTINGS_HREF} className="underline">Add one in Settings › Feedback (Advanced)</a>. You don't need one to send reports.
    </p>
  );
}

/** The inbox with a status filter. */
export function FeedbackInbox({ readerSet }: { readerSet: boolean }) {
  const reports = useReports(readerSet);
  const { items, error, busyId, note, setNote, act, refresh } = reports;
  if (!readerSet) return <NoReader />;
  return (
    <div className="flex flex-col gap-3">
      <StatusFilter {...reports} />
      {note &&<NoticeBar tone={note.tone} onClose={() => setNote(null)}>{note.text}</NoticeBar>}
      {error && <p role="alert" className="text-sm text-tone-danger-fg">Couldn't load the inbox. {error}</p>}
      {!items && !error && <p role="status" className="text-sm text-muted-foreground">Loading…</p>}
      {items && <InboxList items={items} busyId={busyId} onAct={act} onAsked={refresh} />}
    </div>
  );
}
