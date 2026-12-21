import { Fragment, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn.ts";
import type { ConvState } from "@/lib/conversation.vad.ts";
import { micLevel, smoothMouth } from "@/lib/companion.mouth.ts";
import { SELECTED_FILL } from "@/lib/selected.style.ts";
import type { SubtitleLine } from "@/lib/subtitle.store.ts";
import { splitWords, wordAt } from "@/lib/subtitle.timing.ts";
import { ROBOT_CSS, RobotBust, useEye } from "./companion.robot.tsx";

// The companion's face (T-857, T-868): Central's robot bust (companion.robot.tsx) inside a status ring drawn in the app's tone colours. Its mood
// follows the conversation: idle breathes and blinks slowly, listening brightens the eye and swells the ring with the mic level, thinking scans the
// visor, speaking pulses the eye's glow with the reply's loudness and blinks (companion.mouth.ts), paused dims the eye. prefers-reduced-motion stills it all.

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

// Scoped keyframes: the art's motion lives with the art. Everything stops under prefers-reduced-motion.
const CSS = `
.cmp-breathe{transform-origin:60px 100px;animation:cmp-breathe 4.8s ease-in-out infinite}
.cmp-ring{transform-origin:60px 60px;animation:cmp-spin 18s linear infinite}
.cmp-swell{transform-origin:60px 60px}
[data-mood=listening] .cmp-ring{animation-duration:6s}
[data-mood=listening][data-hearing] .cmp-ring{animation-duration:2.5s}
[data-mood=thinking] .cmp-ring{animation-duration:3s}
@keyframes cmp-breathe{0%,100%{transform:translateY(0)}50%{transform:translateY(-1.6px)}}
@keyframes cmp-spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.cmp-breathe,.cmp-ring{animation:none!important}}
`;

const NEON = "var(--tone-info)";

/** How much the ring swells at the loudest mic level. */
const RING_SWELL = 0.12;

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

/** The head itself, `size` px square. `hearing`: the owner's words are flowing (the ring quickens). */
export function CompanionFace({ mood, hearing = false, size }: { mood: Mood; hearing?: boolean; size: number }) {
  const eye = useEye(mood === "speaking");
  const ring = useRing(mood === "listening");
  const lit = mood !== "idle";
  return (
    <svg viewBox="0 0 120 120" width={size} height={size} aria-hidden data-mood={mood} data-hearing={hearing || undefined} className="overflow-visible drop-shadow-[0_0_10px_var(--tone-info)]">
      <style>{CSS + ROBOT_CSS}</style>
      <defs>
        <radialGradient id="cmp-glow"><stop offset="0" stopColor={NEON} stopOpacity=".35" /><stop offset="1" stopColor={NEON} stopOpacity="0" /></radialGradient>
      </defs>
      <circle cx="60" cy="60" r="58" fill="url(#cmp-glow)" />
      {/* Status ring: dashed, slowly turning; swells with the mic level while listening, quickens while thinking. */}
      <g ref={ring} className="cmp-swell">
        <circle className="cmp-ring" cx="60" cy="60" r="55" fill="none" stroke={NEON} strokeWidth={lit ? 2.4 : 1.4} strokeDasharray="10 6 2 6" opacity={lit ? 0.95 : 0.5} />
      </g>
      {/* Central's robot bust; its eye glows and blinks with the mood (companion.robot.tsx). */}
      <g className="cmp-breathe"><RobotBust glow={eye.glow} lid={eye.lid} /></g>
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
