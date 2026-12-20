import { useEffect, useId, useRef, useState } from "react";
import { ChevronRight, Circle, CircleAlert, CircleCheck, CirclePause, LoaderCircle, ScanSearch, X, type LucideIcon } from "lucide-react";
import type { Journey, JourneyStepState } from "../../board/journey.types.ts";
import { JourneyTimeline } from "@/components/workspace.journey.timeline.tsx";
import { LiveDot } from "@/components/live.dot.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { NOW_TICK_MS, useNow } from "@/lib/now.ts";
import { isDismissed, JOURNEY_TONE, JOURNEY_WORD, orderJourneys, readDismissed, saveDismissed, STEP_WORD, stepsText, timeText } from "@/lib/workspace.journey.ts";
import { taskText } from "@/lib/workspace.team.ts";

/** Icon and tone per step state; the word beside it carries the meaning, the colour only backs it up. */
const STEP: Record<JourneyStepState, { icon: LucideIcon; tone: string }> = {
  done: { icon: CircleCheck, tone: "text-tone-success-fg" },
  now: { icon: LoaderCircle, tone: "text-tone-info-fg motion-safe:animate-spin" },
  checking: { icon: ScanSearch, tone: "text-tone-info-fg" },
  next: { icon: Circle, tone: "text-muted-foreground" },
  waiting: { icon: CirclePause, tone: "text-tone-warning-fg" },
  stuck: { icon: CircleAlert, tone: "text-tone-danger-fg" },
};

const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
/** The card never grows past this share of the screen (less on phones); a long journey scrolls inside it. */
const MAX_H = "max-h-[30vh] sm:max-h-[45vh]";
/** Scroll left below this many px still counts as the end (sub-pixel rounding). */
const END_SLACK_PX = 2;

/**
 * The owner's live request as a journey, above the chat: one slim line (title, state word, "2 of 5 done") that opens to the steps,
 * the measured time left and what waits on him. Closed by default; × hides it for this chat until a new request starts there
 * (`chatId`). Text is masked in privacy mode (the host does not). Nothing live, nothing drawn.
 */
export function JourneyCard({ journeys, hidePaths, onAnswer, chatId, defaultOpen = false }: { journeys: readonly Journey[] | undefined; hidePaths: boolean | undefined; onAnswer?: () => void; chatId?: string; defaultOpen?: boolean }) {
  const list = orderJourneys(journeys);
  const [open, setOpen] = useState(defaultOpen);
  const [dismissedAt, setDismissedAt] = useState(() => (chatId ? readDismissed(chatId) : 0));
  const [pick, setPick] = useState(0);
  const [allEvents, setAllEvents] = useState(false);
  const bodyId = useId();
  const now = useNow(NOW_TICK_MS);
  const body = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false);
  const j = list[Math.min(pick, list.length - 1)];
  const checkMore = () => { const el = body.current; setMore(!!el && el.scrollHeight - el.scrollTop - el.clientHeight > END_SLACK_PX); };
  useEffect(checkMore, [open, j, allEvents]);
  if (!j || isDismissed(list, dismissedAt)) return null;
  const mask = (t: string) => taskText(t, hidePaths);
  const eta = timeText(j);
  const tone = JOURNEY_TONE[j.state];
  const waiting = j.waiting.length > 0;
  const others = list.filter((x) => x !== j);
  const dismiss = () => {
    if (!chatId) return;
    const newest = Math.max(...list.map((x) => x.requestId));
    saveDismissed(chatId, newest);
    setDismissedAt(newest);
  };
  return (
    <section aria-label="Your request" className={cn("flex min-w-0 flex-col overflow-hidden rounded-lg border bg-card", open && MAX_H)}>
      <div className="flex min-w-0 items-center">
        <button type="button" aria-expanded={open} aria-controls={bodyId} onClick={() => setOpen((o) => !o)}
          className={cn("flex min-h-9 min-w-0 flex-1 cursor-pointer items-center gap-2 px-3 py-1 text-left hover:bg-surface-hover max-sm:min-h-11", FOCUS, "focus-visible:-outline-offset-2")}>
          <ChevronRight aria-hidden className={cn("size-4 shrink-0 text-muted-foreground motion-safe:transition-transform", open && "rotate-90")} />
          <LiveDot tone={tone} pulse={j.state === "working"} label={JOURNEY_WORD[j.state]} />
          <span className="min-w-0 flex-1 truncate text-sm">{mask(j.title)}</span>
          <ToneBadge tone={waiting ? "warning" : tone} className="shrink-0">{waiting ? JOURNEY_WORD.waiting : JOURNEY_WORD[j.state]}</ToneBadge>
          <span className="shrink-0 text-xs text-muted-foreground tabular-nums max-sm:hidden">{stepsText(j)}</span>
        </button>
        {chatId && (
          <button type="button" aria-label="Hide for this chat" title="Hide for this chat (back when a new request starts)" onClick={dismiss}
            className={cn("inline-flex size-9 shrink-0 cursor-pointer items-center justify-center text-muted-foreground hover:bg-surface-hover hover:text-foreground max-sm:size-11", FOCUS, "focus-visible:-outline-offset-2")}>
            <X aria-hidden className="size-4" />
          </button>
        )}
      </div>
      <div ref={body} id={bodyId} hidden={!open} aria-live="polite" onScroll={checkMore} className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex flex-col gap-3 px-3 py-3">
          <p className={cn("flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground", !eta && "sm:hidden")}>
            <span className="sm:hidden">{stepsText(j)}</span>
            {eta && <span><span aria-hidden className="sm:hidden">· </span>{eta}</span>}
          </p>
          {j.asked && <p className="text-xs break-words text-muted-foreground">You asked: <span className="text-foreground">{mask(j.asked)}</span></p>}
          {j.waiting.length > 0 && (
            <ul aria-label="Waiting on you" className="flex flex-col gap-1.5">
              {j.waiting.map((w, i) => (
                <li key={`${i}:${w}`} className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-tone-warning-border bg-tone-warning-bg px-2.5 py-1.5 text-sm text-tone-warning-fg">
                  <CirclePause aria-hidden className="size-4 shrink-0" />
                  <span className="min-w-0 flex-1 break-words">{mask(w)}</span>
                  {onAnswer && <button type="button" onClick={onAnswer} className={cn("inline-flex min-h-8 shrink-0 items-center rounded-md border border-tone-warning-border px-2.5 text-xs font-medium hover:bg-background/60 max-sm:min-h-11", FOCUS)}>Answer below</button>}
                </li>
              ))}
            </ul>
          )}
          <ol aria-label="Steps" className="flex flex-col gap-1">
            {j.steps.map((s, i) => {
              const v = STEP[s.state];
              return (
                <li key={`${i}:${s.title}`} aria-current={s.state === "now" ? "step" : undefined} className={cn("flex min-w-0 items-start gap-2 text-sm", s.state === "next" && "text-muted-foreground")}>
                  <v.icon aria-hidden className={cn("mt-0.5 size-4 shrink-0", v.tone)} />
                  <span className="min-w-0 flex-1 break-words">
                    <span className={cn(s.state === "now" && "font-medium")}>{mask(s.title)}</span>
                    <span className="text-xs text-muted-foreground"> · {STEP_WORD[s.state]}{s.who ? ` · ${s.who}` : ""}</span>
                    {s.why && (s.state === "stuck" || s.state === "waiting") && <span className="block text-xs text-muted-foreground">{mask(s.why)}</span>}
                  </span>
                </li>
              );
            })}
          </ol>
          <JourneyTimeline events={j.events} now={now} hidePaths={hidePaths} all={allEvents} onToggleAll={() => setAllEvents((a) => !a)} />
          {others.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {others.map((o) => (
                <button key={o.requestId} type="button" onClick={() => { setPick(list.indexOf(o)); setAllEvents(false); }}
                  className={cn("inline-flex min-h-8 max-w-full items-center gap-1.5 rounded-full border bg-background px-2.5 text-xs hover:bg-accent max-sm:min-h-11", FOCUS)}>
                  <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", TONE_CLASSES[JOURNEY_TONE[o.state]].dot)} />
                  <span className="truncate">{mask(o.title)}</span>
                </button>
              ))}
            </div>
          )}
        </div>
        {more && (
          <div aria-hidden className="pointer-events-none sticky bottom-0 -mt-8 flex h-8 items-end justify-center bg-linear-to-t from-card to-transparent pb-1 text-[11px] text-muted-foreground">
            More below
          </div>
        )}
      </div>
    </section>
  );
}
