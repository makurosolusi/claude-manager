import type { ReactNode } from "react";
import { CirclePause, Circle, CircleCheck, ScanSearch, type LucideIcon } from "lucide-react";
import type { Journey, JourneyStepState } from "../../board/journey.types.ts";
import { ActMark } from "@/components/act.mark.tsx";
import { Pager, useCardPager } from "@/components/pager.tsx";
import { JourneyTimeline } from "@/components/workspace.journey.timeline.tsx";
import type { Act } from "@/lib/act.ts";
import { cn } from "@/lib/cn.ts";
import { taskWhy } from "@/lib/host.words.ts";
import { requestCostText } from "@/lib/message.fate.ts";
import { agoText, isOwnStep, journeyWord, rowName, stepsText, stepWord, timeText } from "@/lib/workspace.journey.ts";
import { taskText } from "@/lib/workspace.team.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    cost: "Estimated from token prices, helpers included. Not your bill.", asked: "You asked:", askedWhen: (ago: string) => `Asked ${ago}`,
    waiting: "Waiting on you", answer: "Answer below", steps: "Steps",
    notStarted: "Not started yet: it waits its turn.", idle: "Nobody is working on it right now.",
  },
  {
    cost: "Perkiraan dari harga token, termasuk pembantu. Bukan tagihan Anda.", asked: "Anda meminta:", askedWhen: (ago) => `Diminta ${ago}`,
    waiting: "Menunggu Anda", answer: "Jawab di bawah", steps: "Langkah",
    notStarted: "Belum dimulai: menunggu giliran.", idle: "Saat ini belum ada yang mengerjakannya.",
  },
);

/** The picture per step state: an activity's own, else an icon; the word beside it carries the meaning. */
const STEP: Record<JourneyStepState, { act: Act } | { icon: LucideIcon; tone: string }> = {
  done: { icon: CircleCheck, tone: "text-tone-success-fg" },
  now: { act: "think" },
  checking: { icon: ScanSearch, tone: "text-tone-info-fg" },
  next: { icon: Circle, tone: "text-muted-foreground" },
  waiting: { act: "you" },
  stuck: { act: "failed" },
};
/** A title up to this many characters fits a row even on a phone; a longer one is repeated whole in the details. */
const ROW_TITLE_CHARS = 40;

/** Text compared for saying the same thing: spacing and a closing dot aside. */
const plain = (t: string) => t.replace(/\s+/g, " ").trim().replace(/\.$/, "");

/** What happens with a request that has no steps of its own to show. */
function nowText(j: Journey): string {
  if (j.held) return SAY().idle;
  const why = j.steps[0]?.why;
  if (why) return taskWhy(why);
  if (j.state === "next") return SAY().notStarted;
  if (j.state === "paused") return SAY().idle;
  return j.work?.detail ? taskWhy(j.work.detail) : journeyWord(j.state);
}

/** What opens under a request's row: only what the row does not say already. `ask` is the request's Ask button. */
export function JourneyDetails({ j, name, hidePaths, now, ask, onAnswer, allEvents, onToggleAll, team }: {
  j: Journey; name: string | undefined; hidePaths: boolean | undefined; now: number; ask: ReactNode; onAnswer?: () => void;
  allEvents: boolean; onToggleAll: () => void; team?: ReactNode;
}) {
  const tx = SAY();
  // In a card it opens where the work is: the running or stuck step, else the first unfinished one.
  const at = j.steps.findIndex((s) => s.state === "now" || s.state === "stuck");
  const steps = useCardPager(j.steps, at >= 0 ? at : j.steps.findIndex((s) => s.state !== "done")); // the events fold by themselves
  const mask = (t: string) => taskText(t, hidePaths);
  const own = isOwnStep(j);
  const eta = timeText(j);
  const whole = !own || rowName(j.title, name) !== j.title || j.title.length > ROW_TITLE_CHARS;
  return (
    <div className="flex flex-col gap-3 px-3 py-3">
      <div className="flex min-w-0 items-start gap-2">
        <div className="min-w-0 flex-1">
          {whole && <p className="text-sm font-medium break-words">{mask(j.title)}</p>}
          {own && <p className="text-sm break-words">{mask(nowText(j))}</p>}
        </div>
        {ask}
      </div>
      {(!own || eta) && (
        <p className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
          {!own && <span>{stepsText(j)}</span>}
          {eta && <span>{!own && <span aria-hidden>· </span>}{eta}</span>}
        </p>
      )}
      {j.cost && <p className="text-xs text-muted-foreground tabular-nums" title={tx.cost}>{requestCostText(j.cost)}</p>}
      {j.asked && plain(j.asked) !== plain(j.title) && <p className="text-xs break-words text-muted-foreground">{tx.asked} <span className="text-foreground">{mask(j.asked)}</span></p>}
      {j.askedAt > 0 && <p className="text-xs text-muted-foreground">{tx.askedWhen(agoText(j.askedAt, now))}</p>}
      {j.waiting.length > 0 && (
        <ul aria-label={tx.waiting} className="flex flex-col gap-1.5">
          {j.waiting.map((w, i) => (
            <li key={`${i}:${w}`} className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-tone-warning-border bg-tone-warning-bg px-2.5 py-1.5 text-sm text-tone-warning-fg">
              <CirclePause aria-hidden className="size-4 shrink-0" />
              <span className="min-w-0 flex-1 break-words">{mask(w)}</span>
              {onAnswer && <button type="button" onClick={onAnswer} className="inline-flex min-h-8 shrink-0 items-center rounded-md border border-tone-warning-border px-2.5 text-xs font-medium outline-hidden hover:bg-background/60 focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11">{tx.answer}</button>}
            </li>
          ))}
        </ul>
      )}
      {!own && (
        <ol aria-label={tx.steps} className="flex flex-col gap-1">
          {steps.visible.map((s, i) => {
            const v = STEP[s.state];
            return (
              <li key={`${i}:${s.title}`} aria-current={s.state === "now" ? "step" : undefined} className={cn("flex min-w-0 items-start gap-2 text-sm", s.state === "next" && "text-muted-foreground")}>
                {"act" in v ? <ActMark act={v.act} size={16} className="mt-0.5" /> : <v.icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", v.tone)} />}
                <span className="min-w-0 flex-1 break-words">
                  <span className={cn(s.state === "now" && "font-medium")}>{mask(s.title)}</span>
                  <span className="text-xs text-muted-foreground"> · {stepWord(s.state)}{s.who ? ` · ${s.who}` : ""}</span>
                  {s.why && (s.state === "stuck" || s.state === "waiting") && <span className="block text-xs text-muted-foreground" title={mask(s.why)}>{mask(taskWhy(s.why))}</span>}
                </span>
              </li>
            );
          })}
        </ol>
      )}
      {!own && <Pager {...steps.pager} label={tx.steps} />}
      {team}
      <JourneyTimeline events={j.events} now={now} hidePaths={hidePaths} all={allEvents} onToggleAll={onToggleAll} />
    </div>
  );
}
