import { useEffect, useRef, useState } from "react";
import type { AuditResponse, AuditRow } from "../../server/policy.types.ts";
import { ActivityDigest } from "@/components/activity.digest.tsx";
import { useAnswerRows } from "@/components/answers.log.tsx";
import { EmptyState } from "@/components/empty.state.tsx";
import { HostDownNotice } from "@/components/host.down.notice.tsx";
import { isHostDownText } from "@/lib/host.down.ts";
import { ShowMore, useShowMore } from "@/components/show.more.tsx";
import { Button } from "@/components/ui/button.tsx";
import { type FeedItem, type FeedSource, FEED_SOURCES, foldDays, fromAnswers, fromAudit, fromDecisions, fromReminders, fromWork, mergeFeed, mergeFirstPage, type SourceState, withGaps } from "@/lib/activity.feed.ts";
import { activityVerdict, type Verdict } from "@/lib/activity.verdict.ts";
import type { WindowsView } from "../../server/windows.api.ts";
import { WINDOWS_API } from "@/lib/windows.rows.ts";
import { fetchWork } from "@/lib/work.client.ts";
import type { WorkItem } from "../../work/work.types.ts";
import { getJson, useApi } from "@/lib/api.client.ts";
import { type DecisionRecord, fetchDecisions } from "@/lib/decisions.client.ts";
import { words } from "../../lang/lang.ts";
import { COULDNT } from "@/lib/workspace.dock.read.ts";
import { sinceFor } from "@/lib/range.ts";
import { REMINDER_HISTORY_PATH, type ReminderHistory } from "@/lib/reminders.client.ts";
import { useDeviceNames, useInbox } from "@/lib/use.managers.ts";

const AUDIT_SIZE = 50;
const SAY = words(
  {
    source: { work: "Work", notices: "What happened", decisions: "Decisions", answers: "Answers", reminders: "Reminders" },
    load: (source: string) => `load ${source.toLowerCase()}`, skipped: "Skipped here.", retry: "Try again", loading: "Loading…", more: "Show more",
    quiet: "All quiet", quietLine: "What agents did, managers' decisions, your answers and reminder changes show here.",
    workLine: "What each manager and helper did shows here.",
    answersLine: "No answered items yet. Replies you send show here.", remindersLine: "No reminder changes yet.",
  },
  {
    source: { work: "Kerja", notices: "Yang terjadi", decisions: "Keputusan", answers: "Jawaban", reminders: "Pengingat" },
    load: (source) => `memuat ${source.toLowerCase()}`, skipped: "Dilewati di sini.", retry: "Coba lagi", loading: "Memuat…", more: "Tampilkan lebih banyak",
    quiet: "Sedang tenang", quietLine: "Yang dilakukan agent, keputusan manager, jawaban Anda, dan perubahan pengingat muncul di sini.",
    workLine: "Yang dikerjakan setiap manager dan helper muncul di sini.",
    answersLine: "Belum ada yang dijawab. Balasan yang Anda kirim muncul di sini.", remindersLine: "Belum ada perubahan pengingat.",
  },
);

/** The sources that page over the network; answers come from `useAnswerRows`. */
type Net = Exclude<FeedSource, "answers">;
const NET: readonly Net[] = ["work", "notices", "decisions", "reminders"];
type Cursor = number | string;
interface Slot { items: unknown[]; next?: Cursor; done: boolean; error?: string; hostDown?: boolean }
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

/**
 * Logs › All: work done, what happened, manager decisions, your answers and reminder changes in one newest-first digest.
 * `only` shows one source (Logs › Work, Your answers, Reminders). `since` = the last look, which draws the "Earlier" line and feeds `onVerdict`.
 * Not tied to the time-range picker.
 */
export function ActivityAll({ tick, only, since, onVerdict }: { tick: number; only?: FeedSource; since?: string | null; onVerdict?: (v: Verdict) => void }) {
  const shown: readonly FeedSource[] = only ? [only] : FEED_SOURCES;
  const showKey = shown.join(",");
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
  const failure = (src: Net, e: unknown) => {
    const why = (e as Error).message;
    return { error: COULDNT()(SAY().load(SAY().source[src]), why), hostDown: isHostDownText(why) };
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
      if (g === gen.current) put(src, { items: slotsRef.current[src]?.items ?? [], done: true, ...failure(src, e) });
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
      if (g === gen.current && cur) put(src, { ...cur, done: true, ...failure(src, e) });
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
    answers: { items: fromAnswers(answers.rows, only === "answers"), done: true, error: answers.error ?? undefined, hostDown: answers.hostDown },
  };
  for (const src of NET) {
    const s = slots[src];
    if (s) states[src] = { items: ADAPT[src](s.items), done: s.done, error: s.error, hostDown: s.hostDown };
  }
  const gaps = useApi<WindowsView>(shown.includes("notices") ? WINDOWS_API : null, {}, tick).data?.gaps;
  if (states.notices && gaps) states.notices = { ...states.notices, items: withGaps(states.notices.items, gaps, states.notices.done) };
  const merged = mergeFeed(states, shown);
  // Folded before paging, so a repeat never splits across "Show more" and a fold counts all that is loaded.
  const list = useShowMore(foldDays(merged.items, Date.now()));
  const loading = merged.items.length === 0 && ((shown.includes("answers") && answers.loading) || merged.more.some((src) => src !== "answers" && !slots[src]));
  const errors = shown.filter((src) => states[src]?.error);
  const stopped = errors.filter((src) => states[src]!.hostDown);

  // Only the page's "All" asks for the sentence; a single source may hold items without a time.
  const verdict = loading || !onVerdict ? undefined : activityVerdict(merged.items, since ?? null, Date.now(), { more: merged.more.length > 0, failed: errors.length > 0 });
  useEffect(() => { if (verdict) onVerdict?.(verdict); }, [verdict?.level, verdict?.title]);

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

  return (
    <div className="flex flex-col gap-3">
      {stopped.length > 0 && <HostDownNotice onStarted={() => stopped.forEach(retry)} />}
      {errors.filter((src) => !stopped.includes(src)).map((src) => (
        <div key={src} role="alert" className="flex flex-wrap items-center gap-3 text-sm">
          <span className="text-tone-danger-fg">{src === "answers" ? answers.error : slots[src as Net]?.error} {SAY().skipped}</span>
          <Button size="sm" variant="outline" className="max-sm:min-h-11" onClick={() => retry(src)}>{SAY().retry}</Button>
        </div>
      ))}
      {loading && <p role="status" className="text-sm text-muted-foreground">{SAY().loading}</p>}
      {!loading && errors.length === 0 && merged.items.length === 0 && merged.more.length === 0 && (
        <EmptyState size="compact" bot="manager" title={SAY().quiet} line={only === "work" ? SAY().workLine : only === "answers" ? SAY().answersLine : only === "reminders" ? SAY().remindersLine : SAY().quietLine} />
      )}
      <ActivityDigest rows={list.visible} since={since} tick={tick} card />
      {list.left > 0 && <ShowMore left={list.left} onMore={list.more} />}
      {list.left === 0 && merged.more.length > 0 && !loading && (
        <div><Button variant="outline" size="sm" className="max-sm:min-h-11" busy={paging && "look"} disabled={paging} onClick={() => void showMore()}>{paging ? SAY().loading : SAY().more}</Button></div>
      )}
    </div>
  );
}
