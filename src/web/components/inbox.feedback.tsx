import type { ReactNode } from "react";
import { ArrowLeft } from "lucide-react";
import { InboxRow as ReportDetail, NoReader, StatusFilter, useReports } from "@/components/feedback.inbox.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { failureText, useFeedback, type InboxRow } from "@/lib/feedback.client.ts";
import { hashHref } from "@/lib/hash.route.ts";

/** A report's id as `?c=` carries it. */
export const reportConversation = (id: number): string => `f:${id}`;
export const reportHref = (id?: number): string => hashHref("/inbox", { show: "feedback", c: id === undefined ? undefined : reportConversation(id) });

const STATUS_TONE = { new: "info", claimed: "warning", done: "success" } as const;
const STATUS_TEXT = { new: "New", claimed: "Taken", done: "Done" } as const;

/** One report in the list, looking like a conversation row. Titles and project names were written by others: plain text. */
export function ReportRow({ item, current }: { item: InboxRow; current: boolean }) {
  const status = item.status as keyof typeof STATUS_TEXT;
  const project = item.project || "no project";
  return (
    <li>
      <a href={reportHref(item.id)} data-inbox-row aria-current={current ? "true" : undefined} className="focus-ring flex min-h-11 items-center gap-3 px-3 py-2 hover:bg-accent/50 aria-[current=true]:bg-accent">
        <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-semibold text-muted-foreground">{project.charAt(0).toUpperCase()}</span>
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="min-w-0 flex-1 truncate text-sm font-medium">{item.title}</span>
            <span className="shrink-0 text-xs text-muted-foreground"><RelativeTime iso={new Date(item.updatedAt).toISOString()} /></span>
          </span>
          <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
            <span className="min-w-0 flex-1 truncate">{project} · {item.kind}</span>
            {STATUS_TEXT[status] && <ToneBadge tone={STATUS_TONE[status]}>{STATUS_TEXT[status]}</ToneBadge>}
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
  const readerSet = view.data?.reader.set === true;
  const reports = useReports(readerSet);
  const { items, error, busyId, note, setNote, act, refresh } = reports;
  const picked = items?.find((i) => reportConversation(i.id) === current);
  return (
    <>
      <div className={listClass}>
        {chips}
        {readerSet && <div className="px-3 pb-2"><StatusFilter {...reports} /></div>}
        <div className="min-h-0 flex-1 overflow-y-auto">
          {!view.data && (view.error
            ? <p role="alert" className="p-3 text-sm text-tone-danger-fg">Couldn't load feedback. {failureText(view.error)}</p>
            : <p role="status" className="p-3 text-sm text-muted-foreground">Loading…</p>)}
          {view.data && !readerSet && <div className="p-3"><NoReader /></div>}
          {error && <p role="alert" className="p-3 text-sm text-tone-danger-fg">Couldn't load the inbox. {error}</p>}
          {readerSet && !items && !error && <p role="status" className="p-3 text-sm text-muted-foreground">Loading…</p>}
          {items && items.length === 0 && <p role="status" className="p-3 text-sm text-muted-foreground">No reports here.</p>}
          {items && items.length > 0 && (
            <ul aria-label="Feedback reports" className="divide-y border-t">
              {items.map((i) => <ReportRow key={i.id} item={i} current={reportConversation(i.id) === current} />)}
            </ul>
          )}
        </div>
      </div>
      <section aria-label="Report" className={paneClass}>
        {current && (
          <Button type="button" variant="ghost" size="sm" className="min-h-11 self-start md:hidden" onClick={() => { location.hash = reportHref(); }}><ArrowLeft aria-hidden />Back</Button>
        )}
        <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
          {note && <NoticeBar tone={note.tone} onClose={() => setNote(null)}>{note.text}</NoticeBar>}
          {picked ? <ul className={cn("min-w-0 rounded-lg border [overflow-wrap:anywhere]")}><ReportDetail key={picked.id} item={picked} busy={busyId === picked.id} onAct={act} onAsked={refresh} /></ul>
            : <p role="status" className="m-auto text-sm text-muted-foreground">{current ? "This report is not in the list under this status." : "Choose a report to read it."}</p>}
        </div>
      </section>
    </>
  );
}
