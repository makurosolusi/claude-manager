import { X } from "lucide-react";
import { Fragment, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { words } from "../../lang/lang.ts";
import { dockedBar, SpeechButtons } from "@/components/speech.buttons.tsx";
import { cn } from "@/lib/cn.ts";
import { interruptConversation, useAppConversation } from "@/lib/conversation.app.ts";
import { SELECTED_FILL } from "@/lib/selected.style.ts";
import { findSpoken, flash, MANUAL_HOLD_MS } from "@/lib/subtitle.scroll.ts";
import { hideSubtitles, SUBTITLES_EVENT, subtitlesOn, useSubtitle, type SubtitleLine } from "@/lib/subtitle.store.ts";
import { splitWords, wordAt } from "@/lib/subtitle.timing.ts";
import { speechActive } from "@/lib/voice.stop.ts";

// The spoken reply as a subtitle over the composer (T-848): the sentence being read, its word lit as the voice reaches it, the sentence
// before it faded above. Click it to see the message in the chat (while a conversation reply plays, a click cuts it and listens: T-877);
// ✕ hides it until this conversation ends.

const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

const SAY = words(
  { region: "Subtitles", stop: "Stop the reply and talk", show: "Show this message in the chat", hide: "Hide subtitles", hideTip: "Hide subtitles for this conversation" },
  { region: "Subtitel", stop: "Hentikan balasan dan bicara", show: "Tampilkan pesan ini di chat", hide: "Sembunyikan subtitel", hideTip: "Sembunyikan subtitel untuk percakapan ini" },
);

/** The per-browser Subtitles setting, redrawn when Settings changes it. */
export function useSubtitlesPref(): boolean {
  const [on, setOn] = useState(subtitlesOn);
  useEffect(() => {
    const again = () => setOn(subtitlesOn());
    window.addEventListener(SUBTITLES_EVENT, again);
    return () => window.removeEventListener(SUBTITLES_EVENT, again);
  }, []);
  return on;
}

const wordNow = (cur: SubtitleLine | null): number => (cur?.clock ? wordAt(cur.times, cur.clock()) : -1);

/** The word heard now, read from the player's clock each frame; -1 when none (the clip ended). Shared with the companion's bubble. */
export function useWordIndex(cur: SubtitleLine | null): number {
  const [i, setI] = useState(() => wordNow(cur));
  useEffect(() => {
    const clock = cur?.clock;
    if (!cur || !clock) { setI(-1); return; }
    let raf = 0;
    const step = () => { setI(wordAt(cur.times, clock())); raf = requestAnimationFrame(step); };
    step();
    return () => cancelAnimationFrame(raf);
  }, [cur]);
  return i;
}

/** A sentence's words, one span each, the word heard now (`lit`) highlighted. Shared with the companion's bubble. */
export function LitWords({ text, lit }: { text: string; lit: number }) {
  return splitWords(text).map((w, i) => (
    <Fragment key={i}><span data-lit={i === lit || undefined} className={cn("rounded-sm px-px motion-safe:transition-colors motion-safe:duration-150", i === lit && SELECTED_FILL)}>{w}</span>{" "}</Fragment>
  ));
}

/** Keeps the lit word's line in view in a box two lines tall (the bar and the companion's bubble). */
export function keepLitInView(box: HTMLElement | null, lit: number): void {
  const el = box?.children[lit] as HTMLElement | undefined;
  if (box && el) box.scrollTop = Math.max(0, el.offsetTop - el.offsetHeight);
}

/** The time the owner last scrolled the chat by hand (wheel, finger, keys). */
function useManualScroll(box: RefObject<HTMLElement | null>): RefObject<number> {
  const at = useRef(0);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const mark = () => { at.current = Date.now(); };
    const kinds = ["wheel", "touchmove", "keydown"] as const;
    kinds.forEach((k) => el.addEventListener(k, mark, { passive: true }));
    return () => kinds.forEach((k) => el.removeEventListener(k, mark));
  }, [box]);
  return at;
}

/** `box`: the chat's scroll box; `managerId`: whose chat it is (the chat follows only its own manager's voice). */
export function SubtitleBar({ box, managerId }: { box: RefObject<HTMLElement | null>; managerId: string }) {
  const { cur, prev, hidden } = useSubtitle();
  const on = useSubtitlesPref();
  const word = useWordIndex(cur);
  const manualAt = useManualScroll(box);
  const lines = useRef<HTMLSpanElement>(null);
  const shown = on && !hidden && !!cur;
  const mine = !!cur && (cur.managerId === undefined || cur.managerId === managerId);
  // A tap then stops all speech in the tab: a conversation's reply is cut and it listens, a plain spoken reply just stops (T-877).
  const speaking = useAppConversation().state === "speaking" || speechActive();

  useEffect(() => { // a new sentence: the chat follows to it, unless the owner just scrolled away
    if (!shown || !mine || Date.now() - manualAt.current < MANUAL_HOLD_MS || !box.current) return;
    findSpoken(box.current, cur.text)?.scrollIntoView({ block: "nearest", behavior: reduced() ? "auto" : "smooth" });
  }, [cur?.id, shown]); // eslint-disable-line react-hooks/exhaustive-deps -- once per sentence

  useEffect(() => keepLitInView(lines.current, word), [word]); // a long sentence: keep the lit word's line in the two lines shown

  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { // Pause and Stop are here while this bar can be seen (on a phone the chat may be hidden behind the list)
    const el = root.current;
    if (!shown || !el) return;
    const leave = () => { if (dockedBar.get() === el) dockedBar.set(null); };
    const look = () => { if (el.getClientRects().length > 0) dockedBar.set(el); else leave(); };
    look();
    const seen = new ResizeObserver(look);
    seen.observe(el);
    return () => { seen.disconnect(); leave(); };
  }, [shown]);

  if (!shown) return null;
  const t = SAY();
  const show = () => {
    const el = box.current && findSpoken(box.current, cur.text);
    if (!el) return;
    el.scrollIntoView({ block: "center", behavior: reduced() ? "auto" : "smooth" });
    flash(el, reduced());
  };
  return (
    <div ref={root} role="region" aria-label={t.region} className="flex items-start gap-2 rounded-lg border bg-card px-3 py-2 shadow-sm max-sm:flex-wrap">
      <button type="button" onClick={() => { if (!interruptConversation()) show(); }} disabled={!mine && !speaking}
        title={speaking ? t.stop : mine ? t.show : undefined}
        className="flex min-w-0 flex-1 flex-col gap-0.5 rounded-md text-left outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">
        {prev && <span className="truncate text-xs text-muted-foreground opacity-80">{prev}</span>}
        <span ref={lines} aria-live="off" className="relative max-h-[2.8em] overflow-hidden text-base leading-[1.4] text-foreground sm:text-lg">
          <LitWords text={cur.text} lit={word} />
        </span>
      </button>
      <div className="max-sm:order-last max-sm:flex max-sm:basis-full max-sm:justify-end empty:hidden"><SpeechButtons /></div>
      <button type="button" aria-label={t.hide} title={t.hideTip} onClick={hideSubtitles}
        className="-mr-1 inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:size-11">
        <X aria-hidden className="size-4" />
      </button>
    </div>
  );
}
