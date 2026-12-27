import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight } from "lucide-react";
import { ClampedText } from "@/components/clamped.text.tsx";
import { FieldHint } from "@/components/field.hint.tsx";
import { FilterChips } from "@/components/filter.chips.tsx";
import { PaginatedList } from "@/components/paginated.list.tsx";
import type { Notify } from "@/components/remote.toasts.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { kindIcon } from "@/components/remote.marks.ts";
import { TONE_CLASSES, type ToneKey } from "@/lib/color.tokens.ts";
import { COULDNT } from "@/lib/error.copy.ts";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ackReports, fetchNodeReports, type NodeReports, type ReportView } from "@/lib/nodes.client.ts";
import { groupReports, type ReportGroup } from "@/lib/nodes.reports.group.ts";
import { REMOTES_SAY } from "@/lib/remotes.words.ts";

/** Reports shown at first and added per Show more. */
export const REPORTS_PAGE = 20;
/** The most ids one ack call takes (as the server allows). */
export const MAX_ACK_IDS = 500;
/** The kind chip that shows every kind. */
const ALL_KINDS = "all";
const KIND_TONE: Record<string, ToneKey> = { blocker: "danger", ask: "warning", approval: "warning", alert: "warning", done: "success" };
/** The tone of a report kind's badge; unknown kinds are neutral. */
export const kindTone = (kind: string): ToneKey => KIND_TONE[kind] ?? "neutral";

/** One line of a report group: the kind badge, title, "×N" for repeats and time open the newest body; Mark done sits beside the button, never inside it, and marks every repeat. A day header comes first when the group starts a day. */
export function ReportRow({ g, now, busy, onAck }: { g: ReportGroup; now: number; busy: boolean; onAck: (ids: string[]) => void }) {
  const [open, setOpen] = useState(false);
  const t = REMOTES_SAY();
  const r = g.head;
  const unread = !r.ackedAt;
  const KindIcon = kindIcon(r.kind);
  return (
    <>
    {g.day && <li aria-hidden className="px-1 pt-2 text-xs font-medium text-muted-foreground">{g.day}</li>}
    <li className={cn("rounded-md bg-foreground/[0.04]", !unread && "opacity-70")}>
      <div className="flex flex-wrap items-center gap-x-1 pr-1">
        <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)}
          className="flex min-h-11 min-w-0 basis-full items-center gap-2 rounded-md px-2 py-1 text-left text-sm outline-hidden hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring sm:min-h-9 sm:basis-0 sm:flex-1">
          <ChevronRight aria-hidden className={cn("size-3.5 flex-none text-muted-foreground transition-transform", open && "rotate-90")} />
          <Badge variant="outline" className={cn("uppercase", TONE_CLASSES[kindTone(r.kind)].badge)}><KindIcon aria-hidden />{r.kind}</Badge>
          <span className={cn("min-w-0 flex-1 truncate", unread && "font-medium")}>{r.title}</span>
          {g.count > 1 && <Badge variant="secondary" className="flex-none">×{g.count}</Badge>}
        </button>
        {/* Meta sits beside the button, not in it: under the title on a phone, after it from sm up; it truncates, the action never shrinks. */}
        <span className="flex min-w-0 flex-1 items-center gap-2 truncate pl-8 text-xs text-muted-foreground sm:order-none sm:flex-none sm:pl-0">
          {r.from && <span className="min-w-0 truncate sm:max-w-40">{t.from(r.from)}</span>}
          <span className="flex-none"><RelativeTime iso={new Date(r.createdAt).toISOString()} /></span>
        </span>
        {unread ? <Button size="sm" variant="outline" disabled={busy} className="flex-none" aria-label={t.markDoneAria(r.title)} onClick={() => onAck(g.ids)}>{t.done}</Button> : <span className="flex-none px-2 text-xs text-muted-foreground">{t.handled}</span>}
      </div>
      {open && (
        <div className="flex flex-col gap-1 border-t px-3 py-2">
          {r.body ? <ClampedText text={r.body} lines={3} markdown links={false} /> : <p className="text-sm text-muted-foreground">{t.noText}</p>}
          {r.refs.length > 0 && <p className="break-all font-mono text-xs text-muted-foreground">{r.refs.join(", ")}</p>}
        </div>
      )}
    </li>
    </>
  );
}

/** Reports of one remote: unread first, 20 one-line rows grouped by day then Show more, filters by kind and unread, Mark all read. The text is the remote's own: markdown without links, never HTML. */
export function RemoteReports({ name, stale = false, unread, now, notify, onChanged }: { name: string; stale?: boolean; unread: number; now: number; notify: Notify; onChanged: () => void }) {
  const [kind, setKind] = useState<string | undefined>();
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [data, setData] = useState<NodeReports | null>(null);
  const [rows, setRows] = useState<ReportView[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const latest = useRef(0);
  const status = unreadOnly ? "unread" : "all";
  const t = REMOTES_SAY();

  const load = useCallback(async (offset: number) => {
    // Only the newest request may write: a slower answer for an older filter is dropped.
    const id = ++latest.current;
    try {
      const page = await fetchNodeReports(name, { limit: REPORTS_PAGE, offset, kind, status });
      if (id !== latest.current) return;
      setData(page);
      setRows((old) => (offset === 0 ? page.reports : [...old, ...page.reports]));
      setProblem(null);
    } catch (e) {
      if (id === latest.current) setProblem(COULDNT()(REMOTES_SAY().loadReportsWhat, e instanceof Error ? e.message : String(e)));
    }
  }, [name, kind, status]);
  // A new filter, or a changed unread count (a push, or an ack), starts again from the newest page.
  useEffect(() => { void load(0); }, [load, unread]);

  const groups = useMemo(() => groupReports(rows, now), [rows, now]);
  const shownUnread = rows.filter((r) => !r.ackedAt).map((r) => r.id);
  const filtered = kind !== undefined || unreadOnly;
  // Filtered: only the unread rows loaded under the filter (at most MAX_ACK_IDS); unfiltered: everything.
  const markIds = shownUnread.slice(0, MAX_ACK_IDS);
  const markLabel = filtered ? t.markShown(markIds.length) : t.markAll;
  const ack = async (target: { ids: string[] } | { all: true }) => {
    setBusy(true);
    try {
      const r = await ackReports(name, target);
      notify("success", t.marked(r.acked));
      onChanged();
      await load(0);
    } catch (e) {
      notify("danger", COULDNT()(t.markWhat, e instanceof Error ? e.message : String(e)));
    } finally {
      setBusy(false);
    }
  };

  const kinds = Object.entries(data?.byKind ?? {});
  return (
    <section aria-label={t.reportsOf(name)} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-1">
        <h4 className="mr-1 text-[13px] font-medium text-muted-foreground">{data ? t.reportsUnread(data.unread) : t.reports}</h4>
        {kinds.length > 1 && <FilterChips label={t.kindFilter} value={kind ?? ALL_KINDS} allValue={ALL_KINDS} onChange={(v) => setKind(v === ALL_KINDS ? undefined : v)}
          options={[{ value: ALL_KINDS, label: t.all }, ...kinds.map(([k, n]) => ({ value: k, label: k, count: n }))]} />}
        <label className="ml-1 flex min-h-6 items-center gap-1.5 text-xs max-sm:min-h-11"><input type="checkbox" checked={unreadOnly} onChange={(e) => setUnreadOnly(e.target.checked)} />{t.unreadOnly}</label>
        <span className="ml-auto flex items-center gap-1">
          <Button size="xs" variant="outline" disabled={busy || stale || (filtered ? markIds.length === 0 : !data?.unread)} onClick={() => void ack(filtered ? { ids: markIds } : { all: true })}>{markLabel}</Button>
          <FieldHint text={t.help.markDone} label={markLabel} />
        </span>
      </div>
      {data && <p className="text-xs text-muted-foreground">{data.notice}</p>}
      {problem && <p role="alert" className="text-sm text-tone-danger-fg">{problem}</p>}
      {data && rows.length === 0 && !problem && <p className="text-sm text-muted-foreground">{unreadOnly ? t.noUnread : t.noReports}</p>}
      {!data && !problem && <p role="status" className="text-sm text-muted-foreground">{t.loadingReports}</p>}
      <ul className="flex flex-col gap-1">
        <PaginatedList items={groups} pageSize={REPORTS_PAGE} noun={t.reportsNoun} inList hasMore={data?.next != null} more={() => data?.next != null && void load(data.next)}
          render={(g) => <ReportRow key={g.head.id} g={g} now={now} busy={busy || stale} onAck={(ids) => void ack({ ids })} />} />
      </ul>
    </section>
  );
}
