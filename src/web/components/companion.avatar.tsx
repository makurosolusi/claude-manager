import { Fragment, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn.ts";
import type { ConvState } from "@/lib/conversation.vad.ts";
import { micLevel, mouthLevel, smoothMouth } from "@/lib/companion.mouth.ts";
import { SELECTED_FILL } from "@/lib/selected.style.ts";
import type { SubtitleLine } from "@/lib/subtitle.store.ts";
import { splitWords, wordAt } from "@/lib/subtitle.timing.ts";
import { AgentAvatar } from "./agent.avatar.tsx";

// The companion's face (T-857, T-868): the manager's own bot (AgentAvatar, the purple face the app shows for a manager) inside a status ring drawn
// in the app's tone colours. Its mood follows the conversation: idle floats, breathes its glow and blinks now and then; listening leans in and
// swells the ring with the mic level; thinking tilts its head to and fro while the ring spins faster; speaking nods and pulses its glow with the
// reply's loudness (companion.mouth.ts); paused is dimmed and still. prefers-reduced-motion stills it all.

export type Mood = "idle" | "listening" | "thinking" | "speaking" | "paused";

/** The face's mood for a conversation state. */
export function moodOf(s: ConvState): Mood {
  if (s === "speaking") return "speaking";
  if (s === "listening" || s === "adding" || s === "hearing") return "listening";
  if (s === "thinking" || s === "sending" || s === "starting") return "thinking";
  return s === "paused" ? "paused" : "idle";
}

/** The face's spoken name for each mood (its button's label says it). */
export const MOOD_SAY: Record<Mood, string> = { idle: "idle", listening: "listening", thinking: "thinking", speaking: "speaking", paused: "paused" };

const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

// Scoped keyframes in the 120 unit box: .cmp-bob floats the bot, .cmp-head leans, tilts and nods it about its neck, .cmp-aura is the glow
// behind it. While speaking a script sets .cmp-head and .cmp-aura (the nod), so no CSS animation targets them in that mood.
// Everything stops under prefers-reduced-motion.
export const FACE_CSS = `
.cmp-bob{transform-origin:60px 96px;animation:cmp-bob 4.8s ease-in-out infinite}
.cmp-head{transform-origin:60px 92px;transition:transform .4s ease-out}
.cmp-aura{opacity:.6}
.cmp-ring{transform-origin:60px 60px;animation:cmp-spin 18s linear infinite}
.cmp-swell{transform-origin:60px 60px}
.cmp-face [data-eyes]{transform-box:fill-box;transform-origin:center}
[data-mood=idle] .cmp-aura{animation:cmp-breathe 4.8s ease-in-out infinite}
[data-mood=idle] .cmp-face [data-eyes]{animation:cmp-blink 6.5s infinite}
[data-mood=listening] .cmp-head{transform:translateY(1px) rotate(-5deg) scale(1.03)}
[data-mood=listening] .cmp-aura{opacity:.85}
[data-mood=listening] .cmp-ring{animation-duration:6s}
[data-mood=listening][data-hearing] .cmp-ring{animation-duration:2.5s}
[data-mood=thinking] .cmp-head{animation:cmp-ponder 2.4s ease-in-out infinite}
[data-mood=thinking] .cmp-ring{animation-duration:1.6s}
[data-mood=paused] .cmp-bob,[data-mood=paused] .cmp-ring{animation:none}
[data-mood=paused] .cmp-face{opacity:.45;filter:saturate(.4)}
[data-mood=paused] .cmp-aura{opacity:.15}
@keyframes cmp-bob{0%,100%{transform:translateY(0)}50%{transform:translateY(-2.5px)}}
@keyframes cmp-breathe{0%,100%{opacity:.4}50%{opacity:.8}}
@keyframes cmp-blink{0%,95%,100%{transform:scaleY(1)}97%{transform:scaleY(.1)}}
@keyframes cmp-ponder{0%,100%{transform:rotate(-5deg)}50%{transform:rotate(5deg)}}
@keyframes cmp-spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.cmp-bob,.cmp-head,.cmp-aura,.cmp-ring,.cmp-face [data-eyes]{animation:none!important;transition:none!important}}
`;

const NEON = "var(--tone-info)";

/** How much the ring swells at the loudest mic level. */
const RING_SWELL = 0.12;
/** The speaking nod at the loudest reply: lift (units of the 120 box) and tilt (deg); the glow's opacity at rest and its extra at the loudest. */
export const NOD = { lift: 3, tilt: 4, glow: 0.45, glowGain: 0.55 } as const;

type Styled = { style: { transform: string; opacity: string } };

/** One speaking frame: the head nods and the glow pulses with the reply's openness (0 quiet, 1 loudest). */
export function nodHead(head: Styled, aura: Styled, open: number): void {
  const o = Math.max(0, Math.min(1, Number.isFinite(open) ? open : 0));
  head.style.transform = `translateY(${(-o * NOD.lift).toFixed(2)}px) rotate(${(o * NOD.tilt).toFixed(2)}deg)`;
  aura.style.opacity = (NOD.glow + o * NOD.glowGain).toFixed(3);
}

/** While listening the ring swells with the owner's mic level, read each frame (still under reduced motion). */
function useRing(listening: boolean) {
  const ring = useRef<SVGGElement>(null);
  useEffect(() => {
    const el = ring.current;
    if (!el || !listening || reduced()) return;
    let v = 0, raf = 0;
    const step = () => { v = smoothMouth(v, micLevel()); el.style.transform = `scale(${1 + v * RING_SWELL})`; el.style.opacity = String(0.6 + v * 0.4); raf = requestAnimationFrame(step); };
    step();
    return () => { cancelAnimationFrame(raf); el.style.transform = ""; el.style.opacity = ""; };
  }, [listening]);
  return ring;
}

/** While speaking the head nods and the glow pulses with the reply's loudness, set each frame through refs (no React render; still under reduced motion). */
function useNod(speaking: boolean) {
  const head = useRef<SVGGElement>(null);
  const aura = useRef<SVGCircleElement>(null);
  useEffect(() => {
    const h = head.current, a = aura.current;
    if (!h || !a || !speaking || reduced()) return;
    let open = 0, raf = 0;
    const step = () => { open = smoothMouth(open, mouthLevel()); nodHead(h, a, open); raf = requestAnimationFrame(step); };
    step();
    return () => { cancelAnimationFrame(raf); h.style.transform = ""; a.style.opacity = ""; };
  }, [speaking]);
  return { head, aura };
}

/** Where the manager's bot sits in the 120 unit box (offset from the top left) and its size there. */
const BOT = { at: 24, size: 72 } as const;

/** The head itself, `size` px square. `hearing`: the owner's words are flowing (the ring quickens). */
export function CompanionFace({ mood, hearing = false, size }: { mood: Mood; hearing?: boolean; size: number }) {
  const ring = useRing(mood === "listening");
  const nod = useNod(mood === "speaking");
  const lit = mood !== "idle";
  return (
    <svg viewBox="0 0 120 120" width={size} height={size} aria-hidden data-mood={mood} data-hearing={hearing || undefined} className="overflow-visible drop-shadow-[0_0_8px_var(--tone-info)]">
      <style>{FACE_CSS}</style>
      <defs>
        <radialGradient id="cmp-glow"><stop offset="0" stopColor={NEON} stopOpacity=".35" /><stop offset="1" stopColor={NEON} stopOpacity="0" /></radialGradient>
      </defs>
      <circle ref={nod.aura} className="cmp-aura" cx="60" cy="60" r="58" fill="url(#cmp-glow)" />
      {/* Status ring: dashed, slowly turning; swells with the mic level while listening, spins faster while thinking. */}
      <g ref={ring} className="cmp-swell">
        <circle className="cmp-ring" cx="60" cy="60" r="55" fill="none" stroke={NEON} strokeWidth={lit ? 2.4 : 1.4} strokeDasharray="10 6 2 6" opacity={lit ? 0.95 : 0.5} />
      </g>
      {/* The manager's own bot, the face the app shows for a manager; it floats, leans, tilts and nods with the mood. */}
      <g className="cmp-bob"><g ref={nod.head} className="cmp-head"><g transform={`translate(${BOT.at} ${BOT.at})`}>
        <AgentAvatar role="manager" manager size={BOT.size} decorative className="cmp-face" />
      </g></g></g>
    </svg>
  );
}

/** The word heard now, read from the player's clock each frame; -1 when none (the clip ended). */
function useWordIndex(cur: SubtitleLine | null): number {
  const [i, setI] = useState(-1);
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

/** The speech bubble: the sentence being read with its spoken word lit (the subtitle store's line), or the owner's live words. */
export function SpeechBubble({ cur, live }: { cur: SubtitleLine | null; live: string }) {
  const word = useWordIndex(cur);
  if (!cur && !live) return null;
  return (
    <div role="region" aria-label="Companion speech" className="relative max-w-72 rounded-2xl border border-tone-info-border bg-card/95 px-3 py-2 text-sm leading-snug text-foreground shadow-lg backdrop-blur-sm">
      {cur
        ? <span aria-live="off" className="line-clamp-4">{splitWords(cur.text).map((w, i) => (
            <Fragment key={i}><span data-lit={i === word || undefined} className={cn("rounded-sm px-px motion-safe:transition-colors motion-safe:duration-150", i === word && SELECTED_FILL)}>{w}</span>{" "}</Fragment>
          ))}</span>
        : <span className="line-clamp-3 italic text-muted-foreground">{live}</span>}
    </div>
  );
}
