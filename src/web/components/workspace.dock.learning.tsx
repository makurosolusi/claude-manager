import { ArrowDown, ArrowUp, Brain, TriangleAlert } from "lucide-react";
import { ActBefore, Mark } from "@/components/workspace.dock.marks.tsx";
import type { LearningStats } from "../../learn/learn.types.ts";
import { VerdictLine, type VerdictLevel } from "@/components/verdict.line.tsx";
import { Fold } from "@/components/ui/fold.tsx";
import type { CardView } from "@/components/workspace.dock.cards.tsx";
import { useApi } from "@/lib/api.client.ts";
import { cn } from "@/lib/cn.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { fmtInt } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { useNow } from "@/lib/now.ts";
import { COULDNT, failOf } from "@/lib/workspace.dock.read.ts";
import { words } from "../../lang/lang.ts";

/** The numbers move slowly (days), so the widget reads them every 5 minutes while the tab is visible. */
export const LEARNING_POLL_MS = 5 * 60_000;
const SAY = words(
  {
    notReported: "not reported yet", fromYou: "From you", learned: (n: number, waiting: number) => `Learned ${plural(n, "new thing")} from you this fortnight${waiting ? `, ${waiting} waiting to apply everywhere` : ""}`,
    repeated: "Repeated mistakes", was: (now: number, before: number) => `${now} (was ${before})`, claims: "Helpers' claims checked true",
    checked: (acc: string, was: string | null, n: number) => `${acc}${was === null ? "" : ` (was ${was})`} of ${plural(n, "report")}`,
    lessons: "Lessons for helpers", inUse: (n: number, recur: string) => `${n} in use; mistake came back after a lesson: ${recur}`, memory: "Memory",
    startup: (share: string) => `uses ${share} of its startup budget`, noStartup: (unknown: string) => `startup use ${unknown}`,
    archived: (n: number) => `${n} archived`, tidied: (n: number) => `${n} tidied this fortnight`,
    brain: (notes: number, startup: string, kept: string) => `${plural(notes, "note")}, ${startup}${kept ? ` (${kept})` : ""}`,
    meta: (n: number) => `${n} learned`, filling: "Nothing yet", trend: (rose: boolean, trend: "better" | "worse") => `${rose ? "up" : "down"}, ${trend}`,
    list: "How the manager is learning", see: "See what the manager remembers", load: "load the learning numbers", loading: "Loading…", details: "Details",
    tooEarly: "Too early to say: nothing to compare yet",
    repeatedNow: (now: number, before: number) => `Your manager repeated ${now === 0 ? "no mistakes" : plural(now, "mistake")}, ${before} before`,
    claimsNow: (now: string, before: string) => `Helpers' claims checked true: ${now}, ${before} before`,
  },
  {
    notReported: "belum dilaporkan", fromYou: "Dari Anda", learned: (n, waiting) => `${fmtInt(n)} hal baru dipelajari dari Anda dalam 2 minggu ini${waiting ? `, ${fmtInt(waiting)} menunggu diterapkan di semua tempat` : ""}`,
    repeated: "Kesalahan berulang", was: (now, before) => `${fmtInt(now)} (sebelumnya ${fmtInt(before)})`, claims: "Klaim helper yang terbukti benar",
    checked: (acc, was, n) => `${acc}${was === null ? "" : ` (sebelumnya ${was})`} dari ${fmtInt(n)} laporan`,
    lessons: "Pelajaran untuk helper", inUse: (n, recur) => `${fmtInt(n)} dipakai; kesalahan terulang setelah pelajaran: ${recur}`, memory: "Ingatan",
    startup: (share) => `memakai ${share} dari jatah awalnya`, noStartup: (unknown) => `pemakaian awal ${unknown}`,
    archived: (n) => `${fmtInt(n)} diarsipkan`, tidied: (n) => `${fmtInt(n)} dirapikan dalam 2 minggu ini`,
    brain: (notes, startup, kept) => `${fmtInt(notes)} catatan, ${startup}${kept ? ` (${kept})` : ""}`,
    meta: (n) => `${fmtInt(n)} dipelajari`, filling: "Belum ada", trend: (rose, trend) => `${rose ? "naik" : "turun"}, ${trend === "better" ? "membaik" : "memburuk"}`,
    list: "Cara manager belajar", see: "Lihat yang diingat manager", load: "memuat angka pembelajaran", loading: "Memuat…", details: "Rincian",
    tooEarly: "Terlalu dini untuk menilai: belum ada pembanding",
    repeatedNow: (now, before) => `Manager Anda mengulang ${now === 0 ? "nol" : fmtInt(now)} kesalahan, sebelumnya ${fmtInt(before)}`,
    claimsNow: (now, before) => `Klaim helper yang terbukti benar: ${now}, sebelumnya ${before}`,
  },
);
export const NOT_REPORTED = SAY("en").notReported;
const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

/** Whether a change is good news, bad news or neither (no earlier value, or the same). */
type Trend = "better" | "worse" | null;
interface Line { label: string; value: string; trend: Trend; /** The number went up (the arrow); `trend` says whether that is good (the colour). */ rose?: boolean }

const pct = (x: number) => `${Math.round(x * 100)}%`;
const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;
/** Direction of `now` against `was` when higher is better (`up`) or worse. */
const trendOf = (now: number | null, was: number | null, up: boolean): Trend =>
  now === null || was === null || now === was ? null : (now > was) === up ? "better" : "worse";

/** The card's lines in plain words; an unknown number reads "not reported yet". */
export function learningLines(s: LearningStats): Line[] {
  const { owner, lessons, workers, brain } = s;
  const t = SAY();
  const startup = brain.injectedChars !== null && brain.budgetChars ? t.startup(pct(brain.injectedChars / brain.budgetChars)) : t.noStartup(t.notReported);
  const kept = [brain.archived ? t.archived(brain.archived) : "", brain.merged14d ? t.tidied(brain.merged14d) : ""].filter(Boolean).join(", ");
  return [
    { label: t.fromYou, value: t.learned(owner.captured, owner.waiting), trend: null },
    { label: t.repeated, value: t.was(owner.repeats, owner.repeatsPrev), trend: trendOf(owner.repeats, owner.repeatsPrev, false), rose: owner.repeats > owner.repeatsPrev },
    {
      label: t.claims,
      value: workers.acc === null ? t.notReported : t.checked(pct(workers.acc), workers.accPrev === null ? null : pct(workers.accPrev), workers.n),
      trend: trendOf(workers.acc, workers.accPrev, true),
      rose: (workers.acc ?? 0) > (workers.accPrev ?? 0),
    },
    {
      label: t.lessons,
      value: t.inUse(lessons.active, lessons.recurRate === null ? t.notReported : pct(lessons.recurRate)),
      trend: null,
    },
    { label: t.memory, value: t.brain(brain.live, startup, kept), trend: null },
  ];
}

/** The header: "4 learned" this fortnight, or that it fills in by itself; nothing while not read. */
export const learningMeta = (s: LearningStats | undefined): string => (!s ? "" : s.owner.captured ? SAY().meta(s.owner.captured) : SAY().filling);

function TrendMark({ trend, rose }: Pick<Line, "trend" | "rose">) {
  if (!trend) return null;
  const Icon = rose ? ArrowUp : ArrowDown;
  return <Icon role="img" aria-label={SAY().trend(!!rose, trend)}className={cn("size-3 shrink-0", trend === "better" ? TONE_CLASSES.success.text : TONE_CLASSES.warning.text)} />;
}

/** One sentence from what was counted: repeated mistakes first, else checked claims, else that there is nothing to compare. */
export function learningVerdict({ owner, workers }: LearningStats): { level: VerdictLevel; title: string } {
  const t = SAY();
  const level = (trend: Trend): VerdictLevel => (trend === "better" ? "good" : trend === "worse" ? "warn" : "unknown");
  if (owner.repeats || owner.repeatsPrev) return { level: level(trendOf(owner.repeats, owner.repeatsPrev, false)), title: t.repeatedNow(owner.repeats, owner.repeatsPrev) };
  if (workers.acc !== null && workers.accPrev !== null) return { level: level(trendOf(workers.acc, workers.accPrev, true)), title: t.claimsNow(pct(workers.acc), pct(workers.accPrev)) };
  return { level: "unknown", title: t.tooEarly };
}

/** The verdict, the lines folded under Details, and a link to the memory page (left out on that page). */
export function LearningView({ stats, onPage = false }: { stats: LearningStats; onPage?: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <p role="status" className="min-w-0 px-1 text-sm"><VerdictLine {...learningVerdict(stats)} line="" /></p>
      <Fold keep="learning" title={SAY().details} className="min-w-0 rounded-md bg-foreground/[0.04]">
        <ul aria-label={SAY().list}className="flex min-w-0 flex-col gap-1">
          {learningLines(stats).map((l) => (
            <li key={l.label} className="flex min-w-0 flex-col gap-0.5 px-2 py-1.5 text-xs">
              <span className="flex min-w-0 items-center gap-1 font-medium break-words"><Mark icon={Brain} className="mr-0" />{l.label}<TrendMark trend={l.trend} rose={l.rose} /></span>
              <span className="min-w-0 text-[11px] break-words text-muted-foreground">{l.value}</span>
            </li>
          ))}
        </ul>
      </Fold>
      {!onPage && <a href={hashHref("/memory")} className={cn("flex min-h-8 items-center px-1 text-xs text-muted-foreground underline max-sm:min-h-11", FOCUS)}>{SAY().see}</a>}
    </div>
  );
}

function LearningBody({ data, onPage }: { data: ReturnType<typeof useLearning>; onPage?: boolean }) {
  if (data.error && !data.data) return <p role="alert" className="text-xs break-words text-tone-danger-fg"><Mark icon={TriangleAlert} />{COULDNT()(SAY().load, data.error.message)}</p>;
  if (!data.data) return <p role="status" className="px-1 text-xs text-muted-foreground"><ActBefore act="look" />{SAY().loading}</p>;
  return <LearningView stats={data.data} onPage={onPage} />;
}

const useLearning = (on: boolean) => useApi<LearningStats>(on ? "/api/learning" : null, {}, useNow(LEARNING_POLL_MS));

/** The Learning widget: "Is my manager getting smarter?" Trends of the last 14 days against the 14 before. */
export function useLearningCard(on: boolean): CardView {
  const data = useLearning(on);
  return {
    facts: { content: !!data.data, still: true, loading: data.loading, fail: data.error ? failOf(data.error) : null, okAt: data.okAt },
    meta: learningMeta(data.data), body: <LearningBody data={data} />,
  };
}

/** The expanded layer, and the Memory page: the same numbers, with their own reading. `onPage`: without the link to the page it is on. */
export function LearningPanel({ onPage }: { onPage?: boolean }) {
  return <LearningBody data={useLearning(true)} onPage={onPage} />;
}
