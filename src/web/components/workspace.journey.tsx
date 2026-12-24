import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ChevronRight, Circle, CircleCheck, CirclePause, ScanSearch, X, type LucideIcon } from "lucide-react";
import type { Journey, JourneyStepState } from "../../board/journey.types.ts";
import { ActMark } from "@/components/act.mark.tsx";
import { JourneyTimeline } from "@/components/workspace.journey.timeline.tsx";
import { LiveDot } from "@/components/live.dot.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import type { Act } from "@/lib/act.ts";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { cn } from "@/lib/cn.ts";
import { taskWhy } from "@/lib/host.words.ts";
import { requestCostText } from "@/lib/message.fate.ts";
import { NOW_TICK_MS, useNow } from "@/lib/now.ts";
import { isDismissed, JOURNEY_TONE, journeyWord, orderJourneys, readDismissed, saveDismissed, stepsText, stepWord, timeText } from "@/lib/workspace.journey.ts";
import { taskText } from "@/lib/workspace.team.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    region: "Your request", hide: "Hide for this chat", hideTip: "Hide for this chat (back when a new request starts)", cost: "Estimated from token prices, helpers included. Not your bill.",
    asked: "You asked:", waiting: "Waiting on you", answer: "Answer below", steps: "Steps", more: "More below",
  },
  {
    region: "Permintaan Anda", hide: "Sembunyikan di chat ini", hideTip: "Sembunyikan di chat ini (muncul lagi saat permintaan baru dimulai)", cost: "Perkiraan dari harga token, termasuk pembantu. Bukan tagihan Anda.",
    asked: "Anda meminta:", waiting: "Menunggu Anda", answer: "Jawab di bawah", steps: "Langkah", more: "Masih ada di bawah",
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
/** The activity of the whole request, for its slim line; other states keep a plain dot. */
const HEAD_ACT: Partial<Record<Journey["state"], Act>> = { working: "think", waiting: "you", stuck: "failed" };

const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";
/** The card never grows past this share of the screen (less on phones); a long journey scrolls inside it. */
const MAX_H = "max-h-[30vh] sm:max-h-[45vh]";
/** The folded line: 24 px; on a phone an invisible area over the gaps around it makes the touch 44 px, so no text moves. */
const THIN = "min-h-6 max-sm:relative max-sm:z-1 max-sm:after:absolute max-sm:after:inset-x-0 max-sm:after:-inset-y-2.5 max-sm:after:content-['']";
/** Scroll left below this many px still counts as the end (sub-pixel rounding). */
const END_SLACK_PX = 2;

/**
 * The owner's live request as a journey, above the chat: one slim line (title, state word, "2 of 5 done") that opens to the steps,
 * the measured time left and what waits on him. Closed by default; × hides it for this chat until a new request starts there
 * (`chatId`). Text is masked in privacy mode (the host does not). Nothing live, nothing drawn.
 * `folded` (he scrolled up to read): one thin line, until the pointer, the keyboard focus or a tap brings the card back.
 * `team` (phones): how many work, in place of the state word, and the team under the steps; `onShown` says whether the card is there to hold it.
 */
export function JourneyCard({ journeys, hidePaths, onAnswer, chatId, defaultOpen = false, folded = false, team, onShown }: {
  journeys: readonly Journey[] | undefined; hidePaths: boolean | undefined; onAnswer?: () => void; chatId?: string; defaultOpen?: boolean;
  folded?: boolean; team?: { word: string; node: ReactNode }; onShown?: (shown: boolean) => void;
}) {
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
  const box = useRef<HTMLElement>(null);
  const [peek, setPeek] = useState(false);
  const thin = folded && !peek;
  useEffect(checkMore, [open, thin, j, allEvents]);
  // A tap opens the folded card and has no "leave": the next press anywhere else ends the look.
  useEffect(() => {
    if (!peek) return;
    const off = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setPeek(false); };
    document.addEventListener("pointerdown", off);
    return () => document.removeEventListener("pointerdown", off);
  }, [peek]);
  const shown = !!j && !isDismissed(list, dismissedAt);
  useEffect(() => { onShown?.(shown); return () => onShown?.(false); }, [onShown, shown]);
  if (!j || !shown) return null;
  const tx = SAY();
  const mask = (t: string) => taskText(t, hidePaths);
  const eta = timeText(j);
  const tone = JOURNEY_TONE[j.state];
  const waiting = j.waiting.length > 0;
  const headAct = waiting ? "you" : HEAD_ACT[j.state];
  const others = list.filter((x) => x !== j);
  const dismiss = () => {
    if (!chatId) return;
    const newest = Math.max(...list.map((x) => x.requestId));
    saveDismissed(chatId, newest);
    setDismissedAt(newest);
  };
  return (
    <section ref={box} aria-label={tx.region} data-folded={thin || undefined} className={cn("flex min-w-0 flex-col overflow-hidden rounded-lg border bg-card", thin && "max-sm:overflow-visible", open && !thin && MAX_H)}
      onPointerEnter={(e) => { if (e.pointerType === "mouse") setPeek(true); }} onPointerLeave={(e) => { if (e.pointerType === "mouse") setPeek(false); }}
      onFocus={(e) => { if (e.target.matches(":focus-visible")) setPeek(true); }} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setPeek(false); }}>
      <div className="flex min-w-0 items-center">
        <button type="button" aria-expanded={open && !thin} aria-controls={bodyId} onClick={() => (thin ? setPeek(true) : setOpen((o) => !o))}
          className={cn("flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-3 text-left hover:bg-surface-hover", thin ? THIN : "min-h-9 py-1 max-sm:min-h-11", FOCUS, "focus-visible:-outline-offset-2")}>
          <ChevronRight aria-hidden className={cn("size-4 shrink-0 text-muted-foreground motion-safe:transition-transform", open && !thin && "rotate-90")} />
          {headAct ? <span role="img" aria-label={journeyWord(waiting ? "waiting" : j.state)} className="inline-flex shrink-0"><ActMark act={headAct} size={12} /></span>
            : <LiveDot tone={tone} pulse={false} label={journeyWord(j.state)} />}
          <span className={cn("min-w-0 flex-1 truncate", thin ? "text-xs text-muted-foreground" : "text-sm")}>{mask(j.title)}</span>
          {!thin && (
            <>
              <ToneBadge tone={waiting ? "warning" : tone} className="shrink-0">{waiting ? journeyWord("waiting") : team && j.state === "working" ? team.word : journeyWord(j.state)}</ToneBadge>
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums max-sm:hidden">{stepsText(j)}</span>
            </>
          )}
        </button>
        {chatId && !thin && (
          <button type="button" aria-label={tx.hide} title={tx.hideTip} onClick={dismiss}
            className={cn("inline-flex size-9 shrink-0 cursor-pointer items-center justify-center text-muted-foreground hover:bg-surface-hover hover:text-foreground max-sm:size-11", FOCUS, "focus-visible:-outline-offset-2")}>
            <X aria-hidden className="size-4" />
          </button>
        )}
      </div>
      <div ref={body} id={bodyId} hidden={!open || thin} aria-live="polite" onScroll={checkMore} className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex flex-col gap-3 px-3 py-3">
          <p className={cn("flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground", !eta && "sm:hidden")}>
            <span className="sm:hidden">{stepsText(j)}</span>
            {eta && <span><span aria-hidden className="sm:hidden">· </span>{eta}</span>}
          </p>
          {j.cost && <p className="text-xs text-muted-foreground tabular-nums" title={tx.cost}>{requestCostText(j.cost)}</p>}
          {j.asked && <p className="text-xs break-words text-muted-foreground">{tx.asked} <span className="text-foreground">{mask(j.asked)}</span></p>}
          {j.waiting.length > 0 && (
            <ul aria-label={tx.waiting}className="flex flex-col gap-1.5">
              {j.waiting.map((w, i) => (
                <li key={`${i}:${w}`} className="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-tone-warning-border bg-tone-warning-bg px-2.5 py-1.5 text-sm text-tone-warning-fg">
                  <CirclePause aria-hidden className="size-4 shrink-0" />
                  <span className="min-w-0 flex-1 break-words">{mask(w)}</span>
                  {onAnswer && <button type="button" onClick={onAnswer} className={cn("inline-flex min-h-8 shrink-0 items-center rounded-md border border-tone-warning-border px-2.5 text-xs font-medium hover:bg-background/60 max-sm:min-h-11", FOCUS)}>{tx.answer}</button>}
                </li>
              ))}
            </ul>
          )}
          <ol aria-label={tx.steps}className="flex flex-col gap-1">
            {j.steps.map((s, i) => {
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
          {team?.node}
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
            {tx.more}
          </div>
        )}
      </div>
    </section>
  );
}
