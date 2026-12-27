import { useEffect, type ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { InboxRow as ReportDetail, NoReader, ReportPlace, StatusFilter, useReports } from "@/components/feedback.inbox.tsx";
import { INBOX_ROW } from "@/components/inbox.list.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { failureText, type FeedbackView, type InboxRow } from "@/lib/feedback.client.ts";
import { useFeedback } from "@/lib/feedback.use.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { useHeld } from "@/lib/held.use.ts";
import { TASK_STATUS_ICON } from "@/lib/icon.map.ts";
import { REPORTS_SAY } from "@/lib/inbox.words.ts";

/** A report's id as `?c=` carries it. */
export const reportConversation = (id: number): string => `f:${id}`;
export const reportHref = (id?: number): string => hashHref("/inbox", { show: "feedback", c: id === undefined ? undefined : reportConversation(id) });

const STATUS_TONE = { new: "info", claimed: "warning", done: "success" } as const;

/** One report in the list, looking like a conversation row. Titles and project names were written by others: plain text. */
export function ReportRow({ item, current }: { item: InboxRow; current: boolean }) {
  const status = item.status as keyof typeof STATUS_TONE;
  const label = REPORTS_SAY().status[status];
  const project = item.project || REPORTS_SAY().noProject;
  return (
    <li>
      <a href={reportHref(item.id)} data-inbox-row data-companion-row="" aria-current={current ? "true" : undefined} className={INBOX_ROW}>
        <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-semibold text-muted-foreground">{project.charAt(0).toUpperCase()}</span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="min-w-0 flex-1 truncate text-sm font-medium">{item.title}</span>
            <span className="shrink-0 text-xs text-muted-foreground"><RelativeTime iso={new Date(item.updatedAt).toISOString()} clock /></span>
          </span>
          <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
            <span className="min-w-0 flex-1 truncate">{project} · {item.kind}</span>
            {label && <ToneBadge tone={STATUS_TONE[status]} icon={TASK_STATUS_ICON[status === "new" ? "backlog" : status === "claimed" ? "in_progress" : "done"]}>{label}</ToneBadge>}
          </span>
        </span>
      </a>
    </li>
  );
}

interface Props {
  /** The open `?c=` value. */
  current: string | null;
  /** The filter chips, on top of the list. */
  chips: ReactNode;
  listClass: string;
  paneClass: string;
}

/** Feedback inside the Inbox: the reports in the list pane, the chosen one with its actions beside it. */
export function InboxFeedback({ current, chips, listClass, paneClass }: Props) {
  const view = useFeedback(0);
  const { data: held, hold } = useHeld<FeedbackView>("page:inbox.feedback.view");
  useEffect(() => { if (view.data) hold(view.data); }, [view.data, hold]);
  const data = view.data ?? held;
  const readerSet = data?.reader.set === true;
  const reports = useReports(readerSet);
  const { error, busyId, note, setNote, act, refresh } = reports;
  const items = readerSet ? reports.items : undefined;
  const picked = items?.find((i) => reportConversation(i.id) === current);
  return (
    <>
      <div className={listClass}>
        {chips}
        {readerSet && <div className="px-3 pb-2"><StatusFilter {...reports} /></div>}
        <div className="min-h-0 flex-1 overflow-y-auto">
          {!view.data && view.error && <p role="alert" className="p-3 text-sm text-tone-danger-fg">{REPORTS_SAY().loadFeedback(failureText(view.error))}</p>}
          {!data && !view.error && <p role="status" className="p-3 text-sm text-muted-foreground">{REPORTS_SAY().loading}</p>}
          {data && !readerSet && <div className="p-3"><NoReader /></div>}
          {error && <p role="alert" className="p-3 text-sm text-tone-danger-fg">{REPORTS_SAY().loadInbox(error)}</p>}
          {readerSet && !items && !error && <p role="status" className="p-3 text-sm text-muted-foreground">{REPORTS_SAY().loading}</p>}
          {items && items.length === 0 && <p role="status" className="p-3 text-sm text-muted-foreground">{REPORTS_SAY().none}</p>}
          {items && items.length > 0 && (
            <ul aria-label={REPORTS_SAY().reports} className="flex flex-col gap-1">
              {items.map((i) => <ReportRow key={i.id} item={i} current={reportConversation(i.id) === current} />)}
            </ul>
          )}
        </div>
      </div>
      <section aria-label={REPORTS_SAY().report} className={paneClass}>
        {current && (
          <Button type="button" variant="ghost" size="sm" className="min-h-11 self-start md:hidden" onClick={() => { location.hash = reportHref(); }}><ArrowLeft aria-hidden />{REPORTS_SAY().back}</Button>
        )}
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
          {note && <NoticeBar tone={note.tone} onClose={() => setNote(null)}>{note.text}</NoticeBar>}
          {picked ? <div className="min-w-0 rounded-lg bg-card [overflow-wrap:anywhere]"><ReportPlace item={picked} /><ul><ReportDetail key={picked.id} item={picked} busy={busyId === picked.id} onAct={act} onAsked={refresh} /></ul></div>
            : <p role="status" className="m-auto text-sm text-muted-foreground">{current ? REPORTS_SAY().hidden : REPORTS_SAY().choose}</p>}
        </div>
      </section>
    </>
  );
}
