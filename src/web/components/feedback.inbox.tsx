import { useCallback, useEffect, useId, useState } from "react";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { ApiWriteError } from "@/lib/api.write.ts";
import { cn } from "@/lib/cn.ts";
import { FilterChips } from "@/components/filter.chips.tsx";
import { FEEDBACK_INBOX_SAY } from "@/lib/feedback.inbox.words.ts";
import {
  actOnItem, askManager, FEEDBACK_POLL_MS, getInbox, getItem, inboxFailureText, type InboxAction, type InboxDetail, type InboxItem, type InboxRow as FeedbackRow,
} from "@/lib/feedback.client.ts";
import { fmtDuration } from "@/lib/format.ts";
import { startVisiblePoll } from "@/lib/poll.visible.ts";
import { settingsHref } from "@/lib/settings.routes.ts";
import { useHeld } from "@/lib/held.use.ts";
import { heldName } from "@/lib/workspace.dock.read.ts";

// Inbox › Feedback: the reports for the projects of this computer (the server filters them by the reader token and adds the
// folder, its manager and any ask). Ask manager comes first: the owner talks it over with the manager before anything is taken.
// Take marks one as yours, Release gives it back, Resolve closes it with an optional note, Details shows the text as plain text.
// The list re-reads while the tab is visible, so what a colleague took shows up without a reload.

const BTN = "max-sm:min-h-11";
const NOTE_MAX = 500;
const SHORT_SHA = 7;
const NO_MANAGER = "no-manager";
export const DEFAULT_STATUS = "new";
/** Where the reader token is set. */
export const FEEDBACK_SETTINGS_HREF = settingsHref("feedback");
type Note = { tone: "success" | "danger" | "warning" | "info"; text: string } | null;
type OnAct = (item: InboxItem, action: InboxAction, note?: string) => void;

const statusText = (s: string) => (FEEDBACK_INBOX_SAY().status as Readonly<Record<string, string>>)[s] ?? s;
export const chatHref = (managerId: string) => `#/workspace?chat=${encodeURIComponent(managerId)}`;
const managerName = (row: FeedbackRow) => row.place?.managerName ?? FEEDBACK_INBOX_SAY().theManager;
const linkBtn = cn(buttonVariants({ variant: "link", size: "sm" }), "min-h-11 px-1 sm:min-h-0");

/** "Fixed in T-12 (abc1234)" and the resolve note for a linked task that is done with commits, or null. */
export function fixOf(row: FeedbackRow): { label: string; note: string } | null {
  const task = row.asked?.task;
  const sha = task?.commits[0];
  if (!task || task.status !== "done" || !sha) return null;
  const short = sha.slice(0, SHORT_SHA);
  // The note is stored with the report, so it stays English whatever the screen's language is.
  return { label: FEEDBACK_INBOX_SAY().fixedIn(task.id, short), note: FEEDBACK_INBOX_SAY("en").fixNote(task.id, short) };
}

/** Body, repeats and comments of one report. Every text was written by others, so it is shown as plain text only. */
export function DetailView({ detail }: { detail: InboxDetail }) {
  const t = FEEDBACK_INBOX_SAY();
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-md bg-foreground/[0.04] p-3 text-sm">
      <p className="whitespace-pre-wrap break-words">{detail.body}</p>
      {detail.note && <p className="break-words text-xs text-muted-foreground">{t.resolveNote} {detail.note}</p>}
      {detail.occurrences.length > 1 && (
        <section aria-label={t.repeats} className="flex flex-col gap-1">
          <h4 className="text-xs font-medium">{t.repeats} ({detail.occurrences.length})</h4>
          {detail.occurrences.map((o) => <p key={`${o.createdAt}-${o.cmVersion}`} className="whitespace-pre-wrap break-words text-xs text-muted-foreground">v{o.cmVersion}: {o.body}</p>)}
        </section>
      )}
      {detail.comments.length > 0 && (
        <section aria-label={t.comments} className="flex flex-col gap-1">
          <h4 className="text-xs font-medium">{t.comments} ({detail.comments.length})</h4>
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

  const t = FEEDBACK_INBOX_SAY();
  async function ask() {
    setAsking(true);
    setNotice(null);
    try {
      const r = await askManager(item.id);
      setNotice({ tone: "success", text: t.sentTo(r.managerName ?? name) });
      onAsked?.();
    } catch (err) {
      const folder = item.place?.folder;
      setNotice({ tone: "danger", text: err instanceof ApiWriteError && err.code === NO_MANAGER ? t.noManagerRunning(folder ?? null) : inboxFailureText(err) });
    } finally {
      setAsking(false);
    }
  }
  return (
    <li className="flex min-w-0 flex-col gap-2 border-b border-border px-4 py-3 last:border-b-0">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant="outline">{item.kind}</Badge>
        <span className="min-w-0 flex-1 break-words text-sm font-medium">{item.title}</span>
        <span className="text-xs text-muted-foreground">{statusText(item.status)}{item.claimedBy ? ` ${t.by(item.claimedBy)}` : ""}</span>
      </div>
      <p className="break-words text-xs text-muted-foreground">
        {[item.project || t.noProject, item.machine, item.count > 1 ? t.times(item.count) : null, item.labels.join(", ") || null].filter(Boolean).join(" · ")}
      </p>
      {asked && (
        <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          <span>{t.asked(name, fmtDuration(Math.max(0, now - asked.at)))}</span>
          <a href={chatHref(asked.managerId)} className={linkBtn}>{t.openChat}</a>
        </p>
      )}
      {fix && open && (
        <p className="flex flex-wrap items-center gap-x-2 text-sm">
          <span>{fix.label}</span>
          <Button type="button" size="sm" className={BTN} disabled={busy} onClick={() => onAct(item, "resolve", fix.note)}>{t.resolveWith}</Button>
        </p>
      )}
      {open && !resolving && (
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" className={BTN} disabled={busy || asking} onClick={() => void ask()}>{asked ? t.askAgain : t.askManager}</Button>
          {item.status === "new" && <Button type="button" size="sm" variant="outline" className={BTN} disabled={busy} onClick={() => onAct(item, "take")}>{t.take}</Button>}
          {item.status === "claimed" && <Button type="button" size="sm" variant="outline" className={BTN} disabled={busy} onClick={() => onAct(item, "release")}>{t.release}</Button>}
          <Button type="button" size="sm" variant="outline" className={BTN} disabled={busy} onClick={() => setResolving(true)}>{t.resolve}</Button>
          <Button type="button" size="sm" variant="ghost" className={BTN} aria-expanded={details} onClick={() => setDetails((d) => !d)}>{t.details}</Button>
        </div>
      )}
      {!open && <div><Button type="button" size="sm" variant="ghost" className={BTN} aria-expanded={details} onClick={() => setDetails((d) => !d)}>{t.details}</Button></div>}
      {notice && (
        <NoticeBar tone={notice.tone} onClose={() => setNotice(null)}>
          {notice.text}{notice.tone === "success" && chat && <> <a href={chatHref(chat)} className="underline">{t.openTheChat}</a></>}
        </NoticeBar>
      )}
      {open && resolving && (
        <form className="flex flex-col gap-2 sm:flex-row" onSubmit={(e) => { e.preventDefault(); onAct(item, "resolve", note.trim()); setResolving(false); setNote(""); }}>
          <label htmlFor={noteId} className="sr-only">{t.noteOptional}</label>
          <Input id={noteId} value={note} maxLength={NOTE_MAX} placeholder={t.noteOptional} onChange={(e) => setNote(e.target.value)} />
          <div className="flex shrink-0 gap-2">
            <Button type="submit" size="sm" className={BTN} disabled={busy}>{t.resolve}</Button>
            <Button type="button" size="sm" variant="outline" className={BTN} onClick={() => setResolving(false)}>{t.cancel}</Button>
          </div>
        </form>
      )}
      {details && (detail === null ? <p role="status" className="text-xs text-muted-foreground">{t.loading}</p>
        : typeof detail === "string" ? <p role="alert" className="text-xs text-tone-danger-fg">{t.detailFailed(detail)}</p>
        : <DetailView detail={detail} />)}
    </li>
  );
}

/** The project folder a report belongs to and the manager that owns it there. */
export function ReportPlace({ item }: { item: FeedbackRow }) {
  const place = item.place;
  const t = FEEDBACK_INBOX_SAY();
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2">
      <h2 className="min-w-0 break-words text-sm font-semibold">{place?.folder ?? t.noFolder}</h2>
      {place?.managerId
        ? <a href={chatHref(place.managerId)} className={cn(buttonVariants({ variant: "outline", size: "sm" }), "min-h-11 sm:min-h-0")}>{t.managerOf(place.managerName ?? null)}</a>
        : <span className="text-xs text-muted-foreground">{t.noManager}</span>}
    </div>
  );
}

/** The reports of one status, re-read while the tab is visible, with the take, release and resolve actions. */
export function useReports(readerSet: boolean) {
  const [status, setStatus] = useState<string>(DEFAULT_STATUS);
  // Held per status; take, release and resolve on an old row are rechecked by the server.
  const { data: items, hold } = useHeld<FeedbackRow[]>(heldName("page:inbox.feedback", status), readerSet);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [note, setNote] = useState<Note>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!readerSet) return;
    const ctrl = new AbortController();
    const load = () => getInbox(status, ctrl.signal).then(
      (list) => { hold(list); setError(null); },
      (err: unknown) => { if (!ctrl.signal.aborted) setError(inboxFailureText(err)); },
    );
    void load();
    const stop = startVisiblePoll(load, FEEDBACK_POLL_MS);
    return () => { stop(); ctrl.abort(); };
  }, [readerSet, status, tick, hold]);
  const refresh = useCallback(() => setTick((t) => t + 1), []);
  const act = useCallback(async (item: InboxItem, action: InboxAction, text?: string) => {
    setBusyId(item.id);
    setNote(null);
    try {
      await actOnItem(item.id, action, text);
      const t = FEEDBACK_INBOX_SAY();
      setNote({ tone: "success", text: action === "take" ? t.taken : action === "release" ? t.released : t.resolved });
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
  const t = FEEDBACK_INBOX_SAY();
  const filters = [{ value: "new", label: t.status.new }, { value: "claimed", label: t.status.claimed }, { value: "done", label: t.status.done }, { value: "", label: t.status.all }];
  return (
    <div className="flex flex-wrap items-center gap-2">
      <FilterChips label={t.filterLabel} options={filters} value={status} onChange={setStatus} />
      <Button type="button" size="sm" variant="ghost" className={BTN} onClick={refresh}>{t.refresh}</Button>
      {items && <span className="text-xs text-muted-foreground">{t.reports(items.length)}</span>}
    </div>
  );
}

/** Shown without a reader token: it only says how to get one, nothing is asked or blocked. */
export function NoReader() {
  const t = FEEDBACK_INBOX_SAY();
  return (
    <p className="text-sm text-muted-foreground">
      {t.noReader} <a href={FEEDBACK_SETTINGS_HREF} className="underline">{t.addToken}</a>. {t.noNeed}
    </p>
  );
}
