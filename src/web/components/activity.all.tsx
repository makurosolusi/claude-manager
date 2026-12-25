import { useEffect, useRef, useState } from "react";
import type { AuditResponse, AuditRow } from "../../server/policy.types.ts";
import { AnswerItem, useAnswerRows } from "@/components/answers.log.tsx";
import { BotIdentity } from "@/components/bot.identity.tsx";
import { EmptyState } from "@/components/empty.state.tsx";
import { NoticeRow } from "@/components/notice.row.tsx";
import { ReminderChangeItem } from "@/components/reminder.history.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ShowMore, useShowMore } from "@/components/show.more.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { WorkPanel } from "@/components/work.panel.tsx";
import { WorkRow } from "@/components/work.row.tsx";
import { type FeedItem, type FeedSource, FEED_SOURCES, daySections, fromAnswers, fromAudit, fromDecisions, fromReminders, fromWork, mergeFeed, mergeFirstPage, shownSources, type SourceState, toggleShown, withGaps } from "@/lib/activity.feed.ts";
import type { WindowsView } from "../../server/windows.api.ts";
import { WindowRow } from "@/components/windows.row.tsx";
import { WINDOWS_API } from "@/lib/windows.rows.ts";
import { fetchWork, type WorkRowItem } from "@/lib/work.client.ts";
import type { WorkItem } from "../../work/work.types.ts";
import { getJson, useApi } from "@/lib/api.client.ts";
import { cn } from "@/lib/cn.ts";
import { SELECTED } from "@/lib/selected.style.ts";
import { DECISION_BADGE, type DecisionRecord, fetchDecisions } from "@/lib/decisions.client.ts";
import { words } from "../../lang/lang.ts";
import { COULDNT } from "@/lib/workspace.dock.read.ts";
import { hashHref, useHashRoute } from "@/lib/hash.route.ts";
import { sinceFor } from "@/lib/range.ts";
import { REMINDER_HISTORY_PATH, type ReminderHistory } from "@/lib/reminders.client.ts";
import { useDeviceNames, useInbox } from "@/lib/use.managers.ts";

const AUDIT_SIZE = 50;
const SAY = words(
  {
    source: { work: "Work", notices: "What happened", decisions: "Decisions", answers: "Answers", reminders: "Reminders" },
    show: "Show", all: "All", decision: "Decision", openChat: "Open chat", allDecisions: "All decisions", reminder: "Reminder", openReminders: "Open reminders",
    load: (source: string) => `load ${source.toLowerCase()}`, skipped: "Skipped here.", retry: "Try again", loading: "Loading…", more: "Show more",
    quiet: "All quiet", quietLine: "What agents did, managers' decisions, your answers and reminder changes show here.",
    workLine: "What each manager and helper did shows here.",
  },
  {
    source: { work: "Kerja", notices: "Yang terjadi", decisions: "Keputusan", answers: "Jawaban", reminders: "Pengingat" },
    show: "Tampilkan", all: "Semua", decision: "Keputusan", openChat: "Buka chat", allDecisions: "Semua keputusan", reminder: "Pengingat", openReminders: "Buka pengingat",
    load: (source) => `memuat ${source.toLowerCase()}`, skipped: "Dilewati di sini.", retry: "Coba lagi", loading: "Memuat…", more: "Tampilkan lebih banyak",
    quiet: "Sedang tenang", quietLine: "Yang dilakukan agent, keputusan manager, jawaban Anda, dan perubahan pengingat muncul di sini.",
    workLine: "Yang dikerjakan setiap manager dan pembantu muncul di sini.",
  },
);
const LINK = "focus-ring-inset inline-flex items-center rounded-sm text-sm underline underline-offset-4 max-sm:min-h-11";

/** The sources that page over the network; answers come from `useAnswerRows`. */
type Net = Exclude<FeedSource, "answers">;
const NET: readonly Net[] = ["work", "notices", "decisions", "reminders"];
type Cursor = number | string;
interface Slot { items: unknown[]; next?: Cursor; done: boolean; error?: string }
type Slots = Partial<Record<Net, Slot>>;
interface Page { items: unknown[]; next?: Cursor }

/** One page of a source; `cursor` is the audit page (1-based), the `before` offset or the work cursor, undefined for the first page. */
const FETCH: Record<Net, (cursor?: Cursor) => Promise<Page>> = {
  work: (cursor) => fetchWork(cursor as string | undefined),
  notices: async (cursor) => {
    const page = (cursor as number | undefined) ?? 1;
    const r = await getJson<AuditResponse>("/api/policy/audit", { since: sinceFor("all"), page, size: AUDIT_SIZE });
    return { items: r.items, next: page * AUDIT_SIZE < r.total ? page + 1 : undefined };
  },
  decisions: (cursor) => fetchDecisions({}, cursor as number | undefined),
  reminders: (cursor) => getJson<ReminderHistory>(REMINDER_HISTORY_PATH, { before: cursor }),
};

/** What makes a loaded row the same one after a refresh. */
const ROW_ID: Record<Net, (row: unknown) => string> = {
  work: (r) => (r as WorkItem).id,
  notices: (r) => (r as AuditRow).id,
  decisions: (r) => (r as DecisionRecord).id,
  reminders: (r) => { const l = r as ReminderHistory["items"][number]; return `${l.at}-${l.id}-${l.op}`; },
};

const ADAPT: Record<Net, (items: unknown[]) => FeedItem[]> = {
  work: (i) => fromWork(i as WorkItem[]),
  notices: (i) => fromAudit(i as AuditRow[]),
  decisions: (i) => fromDecisions(i as DecisionRecord[]),
  reminders: (i) => fromReminders(i as ReminderHistory["items"]),
};

/** The source filter: "All" is pressed when nothing is filtered; a source chip is pressed only when it is a chosen filter. */
export function FeedChips({ shown, onToggle, onAll }: { shown: readonly FeedSource[]; onToggle: (id: FeedSource) => void; onAll: () => void }) {
  const all = shown.length === FEED_SOURCES.length;
  const chip = (key: string, label: string, pressed: boolean, onClick: () => void) => (
    <button key={key} type="button" aria-pressed={pressed} onClick={onClick}
      className={cn("focus-ring inline-flex min-h-11 items-center rounded-full border px-3 text-sm sm:min-h-8",
        pressed ? cn(SELECTED, "font-medium") : "text-muted-foreground hover:bg-accent hover:text-foreground")}>
      {label}
    </button>
  );
  return (
    <div role="group" aria-label={SAY().show} className="flex flex-wrap gap-2">
      {chip("all", SAY().all, all, onAll)}
      {FEED_SOURCES.map((id) => chip(id, SAY().source[id],!all && shown.includes(id), () => onToggle(id)))}
    </div>
  );
}

function DecisionItem({ r }: { r: DecisionRecord }) {
  const b = DECISION_BADGE[r.decision];
  return (
    <li className="flex flex-col gap-1 py-2.5 text-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <BotIdentity name={r.worker} size="sm" />
        <ToneBadge tone={b.tone} icon={b.icon}>{b.label}</ToneBadge>
        <ToneBadge>{SAY().decision}</ToneBadge>
        <span className="ml-auto text-xs text-muted-foreground"><RelativeTime iso={r.at} /></span>
      </div>
      {r.summary && <span className="break-words">{r.summary}</span>}
      <span className="break-words text-xs text-muted-foreground">{r.reason}</span>
      <span>
        {r.managerId
          ? <a href={hashHref(`/managers/${encodeURIComponent(r.managerId)}`)} className={LINK}>{SAY().openChat}</a>
          : <a href={hashHref("/logs", { source: "decisions" })} className={LINK}>{SAY().allDecisions}</a>}
      </span>
    </li>
  );
}

function FeedRow({ item, onOpen }: { item: FeedItem; onOpen: (row: WorkRowItem) => void }) {
  switch (item.source) {
    case "work": return <WorkRow item={item.item} onOpen={onOpen} />;
    case "notices": return "gap" in item ? <WindowRow gap={item.gap} /> : <NoticeRow group={item.group} />;
    case "answers": return <AnswerItem r={item.answer} />;
    case "decisions": return <DecisionItem r={item.record} />;
    case "reminders": return (
      <ReminderChangeItem h={item.line} footer={
        <span className="flex flex-wrap items-center gap-2 pt-0.5">
          <ToneBadge>{SAY().reminder}</ToneBadge>
          <a href={hashHref("/reminders", { q: item.line.id })} className={LINK}>{SAY().openReminders}</a>
        </span>} />
    );
  }
}

/**
 * Logs › All: work done, what happened, manager decisions, your answers and reminder changes in one newest-first timeline.
 * `only` shows one source without the chips (Logs › Work). Not tied to the time-range picker.
 */
export function ActivityAll({ tick, only }: { tick: number; only?: FeedSource }) {
  const route = useHashRoute();
  const shown = only ? [only] : shownSources(route.params);
  const showKey = shown.join(",");
  const [open, setOpen] = useState<WorkRowItem>();
  const [slots, setSlots] = useState<Slots>({});
  const slotsRef = useRef<Slots>({});
  const busy = useRef(new Set<Net>());
  const gen = useRef(0);
  const [paging, setPaging] = useState(false);
  const [answersRetry, setAnswersRetry] = useState(0);
  const names = useDeviceNames();
  const answers = useAnswerRows(useInbox().requests, names, tick + answersRetry);

  const put = (src: Net, slot: Slot | undefined) => {
    slotsRef.current = { ...slotsRef.current, [src]: slot };
    setSlots(slotsRef.current);
  };
  /** Loads the next page of one source; a result that lands after a reset (tick) is dropped. */
  const loadNext = async (src: Net) => {
    if (busy.current.has(src)) return;
    busy.current.add(src);
    const g = gen.current;
    const cur = slotsRef.current[src];
    try {
      const page = await FETCH[src](cur?.next);
      // Read again: a refresh may have put newer rows on top while this page was on its way.
      if (g === gen.current) put(src, { items: [...(slotsRef.current[src]?.items ?? []), ...page.items], next: page.next, done: page.next === undefined });
    } catch (e) {
      if (g === gen.current) put(src, { items: slotsRef.current[src]?.items ?? [], done: true, error: COULDNT()(SAY().load(SAY().source[src]), (e as Error).message) });
    } finally {
      if (g === gen.current) busy.current.delete(src);
    }
  };
  /** Puts a fresh first page on top of what is loaded, so the list keeps its pages and its scroll position. */
  const refresh = async (src: Net) => {
    const g = gen.current;
    try {
      const page = await FETCH[src]();
      const cur = slotsRef.current[src];
      if (g === gen.current && cur) put(src, { ...cur, items: mergeFirstPage(cur.items, page.items, ROW_ID[src]), error: undefined });
    } catch (e) {
      const cur = slotsRef.current[src];
      if (g === gen.current && cur) put(src, { ...cur, done: true, error: COULDNT()(SAY().load(SAY().source[src]), (e as Error).message) });
    }
  };

  useEffect(() => {
    gen.current++;
    busy.current.clear();
    for (const src of NET) {
      const cur = slotsRef.current[src];
      const keep = shown.includes(src) && cur && !cur.error;
      if (!keep) put(src, undefined);
      if (shown.includes(src)) void (keep ? refresh(src) : loadNext(src));
    }
  }, [tick]);
  useEffect(() => {
    for (const src of NET) if (shown.includes(src) && !slotsRef.current[src]) void loadNext(src);
  }, [showKey]);

  const states: Partial<Record<FeedSource, SourceState>> = {
    answers: { items: fromAnswers(answers.rows), done: true, error: answers.error ?? undefined },
  };
  for (const src of NET) {
    const s = slots[src];
    if (s) states[src] = { items: ADAPT[src](s.items), done: s.done, error: s.error };
  }
  const gaps = useApi<WindowsView>(shown.includes("notices") ? WINDOWS_API : null, {}, tick).data?.gaps;
  if (states.notices && gaps) states.notices = { ...states.notices, items: withGaps(states.notices.items, gaps, states.notices.done) };
  const merged = mergeFeed(states, shown);
  const list = useShowMore(merged.items);
  const loading = merged.items.length === 0 && merged.more.some((src) => src !== "answers" && !slots[src]);
  const errors = shown.filter((src) => states[src]?.error);

  const toggle = (id: FeedSource) => {
    location.hash = hashHref(route.path, { show: toggleShown(shown, id) });
  };
  const retry = (src: FeedSource) => {
    if (src === "answers") return setAnswersRetry((n) => n + 1);
    put(src, undefined);
    void loadNext(src);
  };
  const showMore = async () => {
    setPaging(true);
    await Promise.all(merged.more.filter((s): s is Net => s !== "answers").map(loadNext));
    setPaging(false);
    list.more();
  };

  const sections = daySections(list.visible, Date.now());
  return (
    <div className="flex flex-col gap-3">
      {!only && <FeedChips shown={shown} onToggle={toggle} onAll={() => { location.hash = hashHref(route.path, { show: undefined }); }} />}
      {errors.map((src) => (
        <div key={src} role="alert" className="flex flex-wrap items-center gap-3 text-sm">
          <span className="text-tone-danger-fg">{src === "answers" ? answers.error : slots[src as Net]?.error} {SAY().skipped}</span>
          <Button size="sm" variant="outline" className="max-sm:min-h-11" onClick={() => retry(src)}>{SAY().retry}</Button>
        </div>
      ))}
      {loading && <p role="status" className="text-sm text-muted-foreground">{SAY().loading}</p>}
      {!loading && sections.length === 0 && merged.more.length === 0 && (
        <EmptyState size="compact" bot="manager" title={SAY().quiet} line={only === "work" ? SAY().workLine : SAY().quietLine} />
      )}
      {sections.map((day) => (
        <section key={day.key} aria-label={day.label} className="rounded-lg border bg-card px-4 py-3">
          <h3 className="text-sm font-semibold">{day.label}</h3>
          <ul className="flex flex-col divide-y">{day.items.map((item) => <FeedRow key={item.key} item={item} onOpen={setOpen} />)}</ul>
        </section>
      ))}
      {list.left > 0 && <ShowMore left={list.left} onMore={list.more} />}
      {list.left === 0 && merged.more.length > 0 && !loading && (
        <div><Button variant="outline" size="sm" className="max-sm:min-h-11" disabled={paging} onClick={() => void showMore()}>{paging ? SAY().loading : SAY().more}</Button></div>
      )}
      <WorkPanel row={open} tick={tick} onClose={() => setOpen(undefined)} />
    </div>
  );
}
