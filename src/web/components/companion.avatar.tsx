import { Fragment, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn.ts";
import type { ConvState } from "@/lib/conversation.vad.ts";
import { micLevel, mouthLevel, smoothMouth } from "@/lib/companion.mouth.ts";
import { SELECTED_FILL } from "@/lib/selected.style.ts";
import type { SubtitleLine } from "@/lib/subtitle.store.ts";
import { splitWords, wordAt } from "@/lib/subtitle.timing.ts";

// The companion's face (T-857): original SVG art, a stylised anime-cyberpunk head with a neon visor, drawn in the app's tone colours so it
// follows the light and dark themes. Its mood follows the conversation: idle breathes and blinks, listening swells its ring with the mic level, thinking
// scans the visor, speaking moves the mouth with the reply's loudness (companion.mouth.ts). prefers-reduced-motion stills it all.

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

/** Mouth shapes: shut it is a thin line, open an oval this many SVG units tall. */
const MOUTH_MAX_RY = 5;

// Scoped keyframes: the art's motion lives with the art. Everything stops under prefers-reduced-motion.
const CSS = `
.cmp-breathe{transform-origin:60px 100px;animation:cmp-breathe 4.8s ease-in-out infinite}
.cmp-blink{transform-origin:60px 52px;animation:cmp-blink 5.2s infinite}
.cmp-ring{transform-origin:60px 60px;animation:cmp-spin 18s linear infinite}
.cmp-swell{transform-origin:60px 60px}
[data-mood=listening] .cmp-ring{animation-duration:6s}
[data-mood=listening][data-hearing] .cmp-ring{animation-duration:2.5s}
[data-mood=thinking] .cmp-scan{animation:cmp-scan 1.3s ease-in-out infinite alternate}
[data-mood=thinking] .cmp-ring{animation-duration:3s}
.cmp-scan{transform-origin:60px 52px}
@keyframes cmp-breathe{0%,100%{transform:translateY(0)}50%{transform:translateY(-1.6px)}}
@keyframes cmp-blink{0%,94%,100%{transform:scaleY(1)}96%{transform:scaleY(.1)}}
@keyframes cmp-spin{to{transform:rotate(360deg)}}
@keyframes cmp-scan{from{transform:translateX(-7px)}to{transform:translateX(7px)}}
@media (prefers-reduced-motion:reduce){.cmp-breathe,.cmp-blink,.cmp-ring,.cmp-scan{animation:none!important}}
`;

const NEON = "var(--tone-info)";
const ACCENT = "var(--tone-danger)";

/** The mouth opens with the reply's loudness, read each frame while speaking (no React render per frame). */
function useMouth(speaking: boolean) {
  const mouth = useRef<SVGEllipseElement>(null);
  useEffect(() => {
    const el = mouth.current;
    if (!el) return;
    if (!speaking || reduced()) { el.setAttribute("ry", speaking ? "2" : "0.6"); return; }
    let open = 0, raf = 0;
    const step = () => { open = smoothMouth(open, mouthLevel()); el.setAttribute("ry", String(0.6 + open * MOUTH_MAX_RY)); raf = requestAnimationFrame(step); };
    step();
    return () => { cancelAnimationFrame(raf); el.setAttribute("ry", "0.6"); };
  }, [speaking]);
  return mouth;
}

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
  const mouth = useMouth(mood === "speaking");
  const ring = useRing(mood === "listening");
  const lit = mood !== "idle";
  return (
    <svg viewBox="0 0 120 120" width={size} height={size} aria-hidden data-mood={mood} data-hearing={hearing || undefined} className="overflow-visible drop-shadow-[0_0_10px_var(--tone-info)]">
      <style>{CSS}</style>
      <defs>
        <linearGradient id="cmp-visor" x1="0" x2="1">
          <stop offset="0" stopColor={NEON} stopOpacity=".95" />
          <stop offset="1" stopColor={ACCENT} stopOpacity=".85" />
        </linearGradient>
        <radialGradient id="cmp-glow"><stop offset="0" stopColor={NEON} stopOpacity=".35" /><stop offset="1" stopColor={NEON} stopOpacity="0" /></radialGradient>
      </defs>
      <circle cx="60" cy="60" r="58" fill="url(#cmp-glow)" />
      {/* Status ring: dashed, slowly turning; swells with the mic level while listening, quickens while thinking. */}
      <g ref={ring} className="cmp-swell">
        <circle className="cmp-ring" cx="60" cy="60" r="55" fill="none" stroke={NEON} strokeWidth={lit ? 2.4 : 1.4} strokeDasharray="10 6 2 6" opacity={lit ? 0.95 : 0.5} />
      </g>
      <g className="cmp-breathe">
        {/* Neck and collar */}
        <path d="M46 92 L46 104 Q60 112 74 104 L74 92 Z" fill="var(--muted)" stroke="var(--border)" />
        <path d="M34 112 Q60 98 86 112" fill="none" stroke={NEON} strokeWidth="2" strokeLinecap="round" />
        {/* Face */}
        <path d="M32 50 Q32 92 60 98 Q88 92 88 50 Q88 24 60 22 Q32 24 32 50 Z" fill="var(--card)" stroke="var(--border)" strokeWidth="1.2" />
        {/* Hair: sharp anime spikes, a neon streak */}
        <path d="M26 56 Q22 22 50 14 L46 6 L60 12 L70 2 L72 14 Q98 18 94 56 L88 44 L84 30 L74 34 L64 24 L56 34 L44 30 L36 44 Z" fill="var(--foreground)" />
        <path d="M70 4 L72 14 Q84 16 90 26" fill="none" stroke={ACCENT} strokeWidth="2.2" strokeLinecap="round" />
        {/* Headphones with neon rings */}
        <rect x="22" y="48" width="10" height="22" rx="4" fill="var(--foreground)" />
        <rect x="88" y="48" width="10" height="22" rx="4" fill="var(--foreground)" />
        <circle cx="27" cy="59" r="3" fill={NEON} opacity={lit ? 1 : 0.6} />
        <circle cx="93" cy="59" r="3" fill={NEON} opacity={lit ? 1 : 0.6} />
        {/* Antenna */}
        <path d="M93 48 L102 30" stroke="var(--foreground)" strokeWidth="2" strokeLinecap="round" />
        <circle cx="102" cy="29" r="2.6" fill={ACCENT} />
        {/* Visor with anime eyes; the eyes blink, and scan while thinking */}
        <rect x="36" y="44" width="48" height="17" rx="8.5" fill="var(--foreground)" opacity=".92" />
        <rect x="36" y="44" width="48" height="17" rx="8.5" fill="url(#cmp-visor)" opacity=".28" />
        <g className="cmp-scan">
          <g className="cmp-blink">
            {mood === "paused"
              ? <><path d="M44 53 h10" stroke={NEON} strokeWidth="2.4" strokeLinecap="round" /><path d="M66 53 h10" stroke={NEON} strokeWidth="2.4" strokeLinecap="round" /></>
              : <><ellipse cx="49" cy="52.5" rx="5" ry="5.6" fill={NEON} /><ellipse cx="71" cy="52.5" rx="5" ry="5.6" fill={NEON} />
                <circle cx="51" cy="50.5" r="1.6" fill="var(--card)" /><circle cx="73" cy="50.5" r="1.6" fill="var(--card)" /></>}
          </g>
        </g>
        <path d="M38 47 L82 47" stroke={NEON} strokeWidth=".8" opacity=".7" />
        {/* Cheek circuit marks */}
        <path d="M38 70 l5 0 l3 3" fill="none" stroke={ACCENT} strokeWidth="1.2" opacity=".7" />
        <path d="M82 70 l-5 0 l-3 3" fill="none" stroke={ACCENT} strokeWidth="1.2" opacity=".7" />
        {/* Mouth: its height follows the reply's loudness */}
        <ellipse ref={mouth} cx="60" cy="80" rx="5" ry="0.6" fill="var(--foreground)" stroke={mood === "speaking" ? NEON : "none"} strokeWidth=".8" />
      </g>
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
