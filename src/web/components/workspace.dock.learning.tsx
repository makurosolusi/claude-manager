import { ArrowDown, ArrowUp } from "lucide-react";
import type { LearningStats } from "../../learn/learn.types.ts";
import type { CardView } from "@/components/workspace.dock.cards.tsx";
import { useApi } from "@/lib/api.client.ts";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { couldnt } from "@/lib/error.copy.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { useNow } from "@/lib/now.ts";
import { failOf } from "@/lib/workspace.dock.read.ts";

/** The numbers move slowly (days), so the widget reads them every 5 minutes while the tab is visible. */
export const LEARNING_POLL_MS = 5 * 60_000;
export const NOT_REPORTED = "not reported yet";
const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

/** Whether a change is good news, bad news or neither (no earlier value, or the same). */
type Trend = "better" | "worse" | null;
interface Line { label: string; value: string; trend: Trend; /** The number went up (the arrow); `trend` says whether that is good (the colour). */ rose?: boolean }

const pct = (x: number) => `${Math.round(x * 100)}%`;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** Direction of `now` against `was` when higher is better (`up`) or worse. */
const trendOf = (now: number | null, was: number | null, up: boolean): Trend =>
  now === null || was === null || now === was ? null : (now > was) === up ? "better" : "worse";

/** The card's lines in plain words; an unknown number reads "not reported yet". */
export function learningLines(s: LearningStats): Line[] {
  const { owner, lessons, workers, brain } = s;
  const waiting = owner.waiting ? `, ${owner.waiting} waiting to apply everywhere` : "";
  const startup = brain.injectedChars !== null && brain.budgetChars ? `uses ${pct(brain.injectedChars / brain.budgetChars)} of its startup budget` : `startup use ${NOT_REPORTED}`;
  const kept = [brain.archived ? `${brain.archived} archived` : "", brain.merged14d ? `${brain.merged14d} tidied this fortnight` : ""].filter(Boolean).join(", ");
  return [
    { label: "From you", value: `Learned ${plural(owner.captured, "new thing")} from you this fortnight${waiting}`, trend: null },
    { label: "Repeated mistakes", value: `${owner.repeats} (was ${owner.repeatsPrev})`, trend: trendOf(owner.repeats, owner.repeatsPrev, false), rose: owner.repeats > owner.repeatsPrev },
    {
      label: "Helpers' claims checked true",
      value: workers.acc === null ? NOT_REPORTED : `${pct(workers.acc)}${workers.accPrev === null ? "" : ` (was ${pct(workers.accPrev)})`} of ${plural(workers.n, "report")}`,
      trend: trendOf(workers.acc, workers.accPrev, true),
      rose: (workers.acc ?? 0) > (workers.accPrev ?? 0),
    },
    {
      label: "Lessons for helpers",
      value: `${lessons.active} in use; mistake came back after a lesson: ${lessons.recurRate === null ? NOT_REPORTED : pct(lessons.recurRate)}`,
      trend: null,
    },
    { label: "Memory", value: `${plural(brain.live, "note")}, ${startup}${kept ? ` (${kept})` : ""}`, trend: null },
  ];
}

/** The header: "4 learned" this fortnight; nothing when none. */
export const learningMeta = (s: LearningStats | undefined): string => (s?.owner.captured ? `${s.owner.captured} learned` : "");

function TrendMark({ trend, rose }: Pick<Line, "trend" | "rose">) {
  if (!trend) return null;
  const Icon = rose ? ArrowUp : ArrowDown;
  return <Icon role="img" aria-label={`${rose ? "up" : "down"}, ${trend}`}className={cn("size-3 shrink-0", trend === "better" ? TONE_CLASSES.success.text : TONE_CLASSES.warning.text)} />;
}

/** The lines (each wraps at any width), and a link to the memory page (left out on that page). */
export function LearningView({ stats, onPage = false }: { stats: LearningStats; onPage?: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <ul aria-label="How the manager is learning" className="flex min-w-0 flex-col divide-y rounded-md border">
        {learningLines(stats).map((l) => (
          <li key={l.label} className="flex min-w-0 flex-col gap-0.5 px-2 py-1.5 text-xs">
            <span className="flex min-w-0 items-center gap-1 font-medium break-words">{l.label}<TrendMark trend={l.trend} rose={l.rose} /></span>
            <span className="min-w-0 text-[11px] break-words text-muted-foreground">{l.value}</span>
          </li>
        ))}
      </ul>
      {!onPage && <a href={hashHref("/memory")} className={cn("flex min-h-8 items-center px-1 text-xs text-muted-foreground underline max-sm:min-h-11", FOCUS)}>See what the manager remembers</a>}
    </div>
  );
}

function LearningBody({ data, onPage }: { data: ReturnType<typeof useLearning>; onPage?: boolean }) {
  if (data.error && !data.data) return <p role="alert" className="text-xs break-words text-tone-danger-fg">{couldnt("load the learning numbers", data.error.message)}</p>;
  if (!data.data) return <p role="status" className="px-1 text-xs text-muted-foreground">Loading…</p>;
  return <LearningView stats={data.data} onPage={onPage} />;
}

const useLearning = (on: boolean) => useApi<LearningStats>(on ? "/api/learning" : null, {}, useNow(LEARNING_POLL_MS));

/** The Learning widget, only for an owner who turned it on: "Is my manager getting smarter?" Trends of the last 14 days against the 14 before. */
export function useLearningCard(on: boolean): CardView {
  const data = useLearning(on);
  return {
    facts: { content: !!data.data, loading: data.loading, fail: data.error ? failOf(data.error) : null, okAt: data.okAt },
    meta: learningMeta(data.data), body: <LearningBody data={data} />,
  };
}

/** The expanded layer, and the Memory page: the same numbers, with their own reading. `onPage`: without the link to the page it is on. */
export function LearningPanel({ onPage }: { onPage?: boolean }) {
  return <LearningBody data={useLearning(true)} onPage={onPage} />;
}
