import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { HELD_ROW_ATTR, heldLabel, HeldSend, useKeepHeld } from "@/components/held.row.tsx";
import { KEPT_HIDDEN, onScreen } from "@/components/keep.tsx";
import { useAppConversation } from "@/lib/conversation.app.ts";
import { BALLOON, balloonOf, createHold, errorLabel, wakingOf, type BalloonStatus } from "@/lib/companion.status.ts";
import { useHeld, useHeldAny, type HeldRow } from "@/lib/held.client.ts";
import { useManagerRows } from "@/lib/managers.list.store.ts";
import { callNameOf } from "@/lib/manager.callname.ts";
import { useVoiceOrders } from "@/lib/quick.past.ts";

// The companion's comic balloon (T-890): a hand-drawn speech balloon beside the avatar that says what it is doing, in a couple of emoji and
// icons and two or three words: listening, hearing you, writing down, sending, waking a suspended manager, processing, the team at work, speaking, paused, a failure, then a short
// "Done". It sits on the side toward the page centre and, when that would cover the composer stack, above or below the avatar instead.
// It never shows the subtitle text (the speech bubble and the SubtitleBar own that) and hides while the radial menu is open. Words that were
// heard and not sent stand in it with a Send button while no chat on screen shows them. A hidden aria-live line says the same for screen readers. Under prefers-reduced-motion nothing moves.

export type Place = "side" | "above" | "below";
export interface Box { x: number; y: number; w: number; h: number }
const COMPOSER_STACK = "[data-composer-stack]"; // workspace.active.foot.tsx; the same selector the companion dodges
const GAP_PX = 12;
const EXIT_MS = 160;
const EDGE_PX = 8;
/** What the tilt and the shadow of the wide words balloon add to its measured size, on each side. */
const TILT_PX = 6;
/** How often the words' place is checked against the composer stack, like the companion's own (companion.layer.tsx). */
const PLACE_CHECK_MS = 1000;

const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

/** How far right a `width` wide balloon above or below the avatar's `face` must stand to stay on screen: it ends at the face's right edge. */
export const slideOf = (face: Box, width: number): number => Math.max(0, EDGE_PX - (face.x + face.w - width));

/** Where the balloon (`ball`: its measured size) goes around the avatar's `face` box: beside it toward the page centre when that is on screen and clear of the composer `stack`, else above, else below. */
export function pickPlace(face: Box, ball: { w: number; h: number }, toward: "left" | "right", stack: Box | null, vw: number, vh: number, slide = 0): Place {
  const rects: Record<Place, Box> = {
    side: { x: toward === "left" ? face.x - GAP_PX - ball.w : face.x + face.w + GAP_PX, y: face.y + (face.h - ball.h) / 2, ...ball },
    above: { x: face.x + face.w - ball.w + slide, y: face.y - GAP_PX - ball.h, ...ball },
    below: { x: face.x + face.w - ball.w + slide, y: face.y + face.h + GAP_PX, ...ball },
  };
  const fits = (r: Box) => r.x >= 0 && r.y >= 0 && r.x + r.w <= vw && r.y + r.h <= vh && !(stack && overlaps(r, stack));
  return (["side", "above", "below"] as const).find((p) => fits(rects[p])) ?? "above";
}

export const BALLOON_CSS = `
.cmb{transform:rotate(-1deg);animation:cmb-pop .22s cubic-bezier(.3,1.5,.5,1) both}
.cmb[data-leaving]{animation:cmb-out .16s ease-in both}
.cmb[data-place=side][data-toward=left]{transform-origin:100% 50%}
.cmb[data-place=side][data-toward=right]{transform-origin:0 50%}
.cmb[data-place=above]{transform-origin:85% 100%}
.cmb[data-place=below]{transform-origin:85% 0}
.cmb-dot{display:inline-block;width:4px;height:4px;border-radius:9999px;background:currentColor;margin-inline:1px}
.cmb-dots .cmb-dot{animation:cmb-bounce 1s ease-in-out infinite}
.cmb-ellipsis .cmb-dot{animation:cmb-blink 1.2s ease-in-out infinite}
.cmb-bars{display:inline-flex;align-items:center;gap:2px;height:12px}
.cmb-bar{width:3px;height:100%;border-radius:2px;background:currentColor;transform-origin:center;animation:cmb-bar .8s ease-in-out infinite}
.cmb-dot:nth-child(2),.cmb-bar:nth-child(2){animation-delay:.15s}
.cmb-dot:nth-child(3),.cmb-bar:nth-child(3){animation-delay:.3s}
@keyframes cmb-pop{0%{opacity:0;transform:scale(.3) rotate(-4deg)}70%{opacity:1;transform:scale(1.07) rotate(-1deg)}100%{opacity:1;transform:scale(1) rotate(-1deg)}}
@keyframes cmb-out{to{opacity:0;transform:scale(.3) rotate(-4deg)}}
@keyframes cmb-bounce{0%,100%{transform:translateY(0);opacity:.5}50%{transform:translateY(-3px);opacity:1}}
@keyframes cmb-blink{0%,100%{opacity:.25}50%{opacity:1}}
@keyframes cmb-bar{0%,100%{transform:scaleY(.3)}50%{transform:scaleY(1)}}
@media (prefers-reduced-motion:reduce){.cmb,.cmb[data-leaving],.cmb-dot,.cmb-bar{animation:none!important}.cmb[data-leaving]{opacity:0}}
`;

/** The hand-drawn corner pointing at the avatar: a rotated square whose two outer borders form the tip. */
const TAIL: Record<string, string> = {
  "side-left": "top-1/2 -right-[7px] -mt-[6px] border-t-2 border-r-2",
  "side-right": "top-1/2 -left-[7px] -mt-[6px] border-b-2 border-l-2",
  above: "-bottom-[7px] right-5 border-b-2 border-r-2",
  below: "-top-[7px] right-5 border-t-2 border-l-2",
};

interface Placed { place: Place; toward: "left" | "right"; leaving?: boolean; refEl?: React.Ref<HTMLDivElement> }

/** The drawn frame and its tail, at its place around the avatar. `slide`: how far a balloon above or below stands to the right of its usual place; its tail stays at the avatar. */
function BalloonFrame({ kind, place, toward, leaving = false, refEl, slide = 0, className, children, ...rest }: Placed & { kind: string; slide?: number } & Omit<React.ComponentProps<"div">, "ref" | "style">) {
  const pos = place === "side" ? (toward === "left" ? { right: `calc(100% + ${GAP_PX}px)` } : { left: `calc(100% + ${GAP_PX}px)` }) : place === "above" ? { right: -slide, bottom: `calc(100% + ${GAP_PX}px)` } : { right: -slide, top: `calc(100% + ${GAP_PX}px)` };
  const centered = place === "side" ? { top: "50%", translate: "0 -50%" } : {};
  return (
    <div {...rest} ref={refEl} data-balloon={kind} data-place={place} data-toward={toward} {...(leaving ? { "data-leaving": "" } : {})}
      style={{ ...pos, ...centered }}
      className={`cmb absolute flex w-max rounded-[18px_22px_16px_20px/20px_16px_22px_18px] border-2 border-foreground bg-card px-3 text-sm text-foreground shadow-[2px_3px_0_0_var(--foreground)] ${className}`}>
      <span className={`absolute size-3 rotate-45 border-foreground bg-card ${TAIL[place === "side" ? `side-${toward}` : place]}`} style={place !== "side" && slide ? { marginRight: slide } : undefined} />
      {children}
    </div>
  );
}

/** The words that were heard and not sent, with Send, where their row in the chat is not on screen (T-2469). It takes the pointer; on its way out it does not. */
export function HeldBalloonView({ row, leaving = false, ...placed }: Placed & { row: HeldRow; slide?: number }) {
  const keep = useKeepHeld();
  return (
    <BalloonFrame {...placed} {...keep} kind="held" leaving={leaving} inert={leaving} role="group" aria-label={heldLabel()}
      className={`${leaving ? "pointer-events-none" : "pointer-events-auto"} max-w-[min(18rem,78vw)] flex-col gap-1 py-2`}>
      <p className="relative line-clamp-2 whitespace-normal break-words font-semibold" title={row.text}>{row.text}</p>
      <div className="relative flex items-center justify-between gap-3">
        <span className="min-w-0 text-xs text-muted-foreground">{heldLabel()}</span>
        <HeldSend row={row} />
      </div>
    </BalloonFrame>
  );
}

/** The balloon as drawn: the status' emoji and icons, its label and its small animation. */
export function BalloonView({ status, ...placed }: Placed & { status: BalloonStatus }) {
  return (
    <BalloonFrame {...placed} kind={status.kind} aria-hidden="true" className="pointer-events-none max-w-[min(16rem,70vw)] items-center gap-1.5 whitespace-nowrap py-1.5 font-semibold">
      <span className="relative flex items-center gap-1">
        {status.emoji.map((e) => <span key={e} className="text-base leading-none">{e}</span>)}
        {status.icons.map((Icon, i) => <Icon key={i} className="size-4" strokeWidth={2.5} />)}
      </span>
      <span className="relative min-w-0 truncate">{status.label}</span>
      {status.anim === "bars" ? <span className="cmb-bars relative" aria-hidden="true"><i className="cmb-bar" /><i className="cmb-bar" /><i className="cmb-bar" /></span>
        : status.anim ? <span className={`cmb-${status.anim} relative`} aria-hidden="true"><i className="cmb-dot" /><i className="cmb-dot" /><i className="cmb-dot" /></span> : null}
    </BalloonFrame>
  );
}

const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const boxOf = (r: DOMRect): Box => ({ x: r.left, y: r.top, w: r.width, h: r.height });

/** The held words while no chat on screen shows them, and for the exit after they were sent or their time was over. */
function useHeldAway(): { row: HeldRow; leaving: boolean } | null {
  const held = useHeldAny();
  const [away, setAway] = useState(false);
  const [last, setLast] = useState<HeldRow | null>(null);
  useLayoutEffect(() => { // before the paint, so the words never show twice
    if (!held) { setAway(false); return; }
    const look = () => setAway(![...document.querySelectorAll(`[${HELD_ROW_ATTR}]`)].some(onScreen));
    look();
    const watch = new MutationObserver(look); // another page, or the chat's page hidden or shown again
    watch.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: [KEPT_HIDDEN] });
    return () => watch.disconnect();
  }, [held]);
  const live = away ? held : null;
  useEffect(() => {
    if (live) { setLast(live); return; }
    if (held || reduced()) { setLast(null); return; } // its row in the chat took over: no exit beside it
    const t = setTimeout(() => setLast(null), EXIT_MS);
    return () => clearTimeout(t);
  }, [live, held]);
  if (live) return { row: live, leaving: false };
  return last && !held ? { row: last, leaving: true } : null;
}

/** Mounted inside the companion's avatar box (`size` px square, `fixed`): the balloon for the running conversation. `open`: the radial menu is out (the balloon hides). `greet`: it just opened by itself. */
export function CompanionBalloon({ size, toward, open, greet = false }: { size: number; toward: "left" | "right"; open: boolean; greet?: boolean }) {
  const conv = useAppConversation();
  const rows = useManagerRows();
  const id = conv.activeId ?? conv.boundId ?? conv.centralId;
  const row = rows?.find((r) => r.id === id);
  const on = conv.state !== "off";
  const order = useVoiceOrders(conv.activeId ?? "").row;
  // A step that runs on the Mac is what it is doing now (T-2373).
  const step = on && order && !order.end ? order.step : null;
  const now = balloonOf({ state: conv.state, pause: conv.pause, note: conv.note, workers: row?.workers ?? 0, waking: row ? wakingOf(row.status, callNameOf(row)) : null });
  // Words held back are said where it would only say it listens.
  const unsent = useHeld(conv.activeId ?? "") && now?.kind === "listening" ? { ...now, label: heldLabel() } : now;
  const live = step ? { ...BALLOON.thinking, label: step } : unsent ?? (greet && !on ? BALLOON.ready : null);
  const [held, setHeld] = useState<BalloonStatus | null>(null);
  const [view, setView] = useState<{ s: BalloonStatus; leaving: boolean } | null>(null);
  const [place, setPlace] = useState<Place>("side");
  const [slide, setSlide] = useState(0);
  const was = useRef(on);
  const hold = useRef<ReturnType<typeof createHold> | null>(null);
  const el = useRef<HTMLDivElement>(null);
  if (!hold.current) hold.current = createHold(setHeld);
  const key = live ? `${live.kind}:${live.label}` : "";
  useEffect(() => { // a running conversation ending cleanly says "Done" for a moment; a failure holds its own words
    const ended = was.current && !on && !errorLabel(conv.note);
    was.current = on;
    hold.current!.feed(live, ended);
  }, [key, on]); // eslint-disable-line react-hooks/exhaustive-deps -- `live` follows `key`
  useEffect(() => () => hold.current?.stop(), []);
  useEffect(() => { // pop in at once; on the way out play the exit first (none under reduced motion)
    if (held) { setView({ s: held, leaving: false }); return; }
    if (reduced()) { setView(null); return; }
    setView((v) => (v ? { ...v, leaving: true } : v));
    const t = setTimeout(() => setView(null), EXIT_MS);
    return () => clearTimeout(t);
  }, [held]);
  const heldAway = useHeldAway(); // over every other text
  const words = open ? null : heldAway;
  const shown = view && !open && !words ? view : null;
  const shownKey = shown ? `${shown.s.kind}:${shown.s.label}` : "";
  const put = () => { // beside the avatar toward the page centre, unless that covers the composer stack or leaves the screen
    const me = el.current, face = me?.parentElement;
    if (!me || !face) return;
    const spare = words ? TILT_PX : 0;
    const at = boxOf(face.getBoundingClientRect()), ball = { w: me.offsetWidth + spare, h: me.offsetHeight + 2 * spare };
    const by = words ? slideOf(at, me.offsetWidth) : 0;
    setSlide(by);
    setPlace(pickPlace(at, ball, toward, (() => { const s = [...document.querySelectorAll(COMPOSER_STACK)].find(onScreen)?.getBoundingClientRect(); return s && s.width > 0 ? boxOf(s) : null; })(), innerWidth, innerHeight, by));
  };
  useEffect(put, [shownKey, toward, size]); // eslint-disable-line react-hooks/exhaustive-deps -- `shownKey` is the balloon drawn
  // The words are large: they follow the avatar as it moves (each move draws this anew) and a composer stack that comes or grows.
  const putNow = useRef(put);
  useLayoutEffect(() => { putNow.current = put; if (words) put(); });
  useEffect(() => {
    if (!words) return;
    const t = setInterval(() => putNow.current(), PLACE_CHECK_MS);
    return () => clearInterval(t);
  }, [!words]); // eslint-disable-line react-hooks/exhaustive-deps -- only whether they are there
  const say = heldAway && !heldAway.leaving ? heldLabel() : held?.label ?? (on || greet ? (live?.label ?? "") : "");
  return (
    <>
      <style>{BALLOON_CSS}</style>
      {words && <HeldBalloonView row={words.row} place={place} toward={toward} leaving={words.leaving} slide={slide} refEl={el} />}
      {shown && <BalloonView status={shown.s} place={place} toward={toward} leaving={shown.leaving} refEl={el} />}
      <span className="sr-only" role="status" aria-live="polite" data-balloon-say="">{say}</span>
    </>
  );
}
