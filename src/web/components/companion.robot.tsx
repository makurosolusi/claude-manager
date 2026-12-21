import { useEffect, useRef } from "react";
import { mouthLevel, smoothMouth } from "@/lib/companion.mouth.ts";

// Central's robot bust (T-868): hand-drawn vector art after docs/research/assets/central-robot-ref.png (a white armoured head in 3/4 profile, one
// glowing blue eye in a dark visor, orange shoulder accents). Drawn in a 120 unit box, clipped to the status ring's inner circle. The plating is
// fixed white-grey with a soft dark outline so it reads on light and dark themes alike. A static copy lives at docs/research/assets/central-robot.svg.

/** The eye's glow halo: radius and opacity at rest (open 0) and their extra at the loudest reply (open 1). */
export const GLOW = { r: 9, rGain: 7, opacity: 0.55, opacityGain: 0.45 } as const;
/** While speaking the eye blinks after a random pause in this range (ms), shut for BLINK_MS. */
export const BLINK_GAP_MS = { min: 2000, max: 4000 } as const;
export const BLINK_MS = 130;
/** The eyelid's vertical scale while shut. */
const SHUT = 0.08;

/** Sets the glow halo for a reply openness (0 quiet, 1 loudest). */
export function glowEye(el: Pick<SVGCircleElement, "setAttribute">, open: number): void {
  const o = Math.max(0, Math.min(1, Number.isFinite(open) ? open : 0));
  el.setAttribute("r", (GLOW.r + o * GLOW.rGain).toFixed(2));
  el.setAttribute("opacity", (GLOW.opacity + o * GLOW.opacityGain).toFixed(3));
}

/** The pause before the next speaking blink, from a random number in [0, 1). */
export const nextBlinkMs = (rand: number): number => BLINK_GAP_MS.min + rand * (BLINK_GAP_MS.max - BLINK_GAP_MS.min);

const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** While speaking: the glow follows the reply's loudness each frame and the eye blinks every few seconds; set through refs, no React render. */
export function useEye(speaking: boolean) {
  const glow = useRef<SVGCircleElement>(null);
  const lid = useRef<SVGGElement>(null);
  useEffect(() => {
    const g = glow.current, l = lid.current;
    if (!g || !l || !speaking || reduced()) return;
    let open = 0, raf = 0, blink: ReturnType<typeof setTimeout> | undefined, wake: ReturnType<typeof setTimeout> | undefined;
    const step = () => { open = smoothMouth(open, mouthLevel()); glowEye(g, open); raf = requestAnimationFrame(step); };
    const later = () => {
      blink = setTimeout(() => {
        l.style.transform = `scaleY(${SHUT})`;
        wake = setTimeout(() => { l.style.transform = ""; later(); }, BLINK_MS);
      }, nextBlinkMs(Math.random()));
    };
    step();
    later();
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(blink);
      clearTimeout(wake);
      l.style.transform = "";
      g.removeAttribute("r");
      g.removeAttribute("opacity");
    };
  }, [speaking]);
  return { glow, lid };
}

/** Mood motion for the bust; everything stops under prefers-reduced-motion. */
export const ROBOT_CSS = `
.cmr-lid{transform-origin:77px 52px;transition:transform 60ms}
[data-mood=idle] .cmr-lid{animation:cmr-blink 6.5s infinite}
[data-mood=idle] .cmr-glow{animation:cmr-breathe 4.8s ease-in-out infinite}
[data-mood=listening] .cmr-glow{opacity:1}
[data-mood=paused] .cmr-eye{opacity:.3}
[data-mood=paused] .cmr-glow{opacity:.15}
.cmr-scan{opacity:0}
[data-mood=thinking] .cmr-scan{opacity:.85;animation:cmr-scan 1.4s ease-in-out infinite alternate}
@keyframes cmr-blink{0%,95%,100%{transform:scaleY(1)}97%{transform:scaleY(.08)}}
@keyframes cmr-breathe{0%,100%{opacity:.35}50%{opacity:.7}}
@keyframes cmr-scan{from{transform:translateX(0)}to{transform:translateX(40px)}}
@media (prefers-reduced-motion:reduce){.cmr-lid,.cmr-glow,.cmr-scan{animation:none!important;transition:none!important}}
`;

const PLATE = "url(#cmr-plate)";
const LINE = "#4a5562";
const DARK = "#1b2330";
const ORANGE = "#f28c28";

/** The bust itself, inside a 120 unit viewBox; `glow` and `lid` are the eye's halo and eyelid (useEye). */
export function RobotBust({ glow, lid }: { glow?: React.Ref<SVGCircleElement>; lid?: React.Ref<SVGGElement> }) {
  return (
    <g data-companion="robot">
      <defs>
        <linearGradient id="cmr-plate" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ffffff" /><stop offset=".55" stopColor="#e9eef3" /><stop offset="1" stopColor="#aab6c3" />
        </linearGradient>
        <radialGradient id="cmr-halo"><stop offset="0" stopColor="#7cc4ff" stopOpacity=".95" /><stop offset=".45" stopColor="#2f8cff" stopOpacity=".55" /><stop offset="1" stopColor="#1e6bff" stopOpacity="0" /></radialGradient>
        <radialGradient id="cmr-iris" cx=".45" cy=".45"><stop offset="0" stopColor="#f2fbff" /><stop offset=".4" stopColor="#6fc0ff" /><stop offset="1" stopColor="#1f6dff" /></radialGradient>
        <clipPath id="cmr-clip"><circle cx="60" cy="60" r="52" /></clipPath>
        <clipPath id="cmr-visor"><path d="M52 45C63 42 81 44 95 47L94 54C88 60 76 62 66 58C59 56 54 52 52 45Z" /></clipPath>
      </defs>
      <g clipPath="url(#cmr-clip)" stroke={LINE} strokeWidth=".8" strokeLinejoin="round">
        {/* Shoulders, chest and neck cables */}
        <path d="M42 90L80 90L78 120L46 120Z" fill={DARK} />
        <path d="M4 108C8 90 22 82 38 84C46 86 52 92 54 98L50 120L4 120Z" fill={PLATE} />
        <path d="M70 94C82 86 100 88 114 102L114 120L68 120Z" fill={PLATE} />
        <path d="M24 90C32 90 40 94 46 99L43 103C38 99 31 95 23 95Z M80 97C86 93 92 92 98 93L98 98C92 97 87 98 82 101Z" fill={ORANGE} />
        <path d="M14 104C24 100 36 104 44 112 M84 106C92 103 102 104 108 108" fill="none" opacity=".7" />
        <path d="M49 62L45 92L77 92L72 76Z" fill={DARK} />
        <path d="M52 70L50 90 M58 74L57 91 M64 78L65 91" fill="none" stroke="#56606c" strokeWidth="1.6" />
        <circle cx="68" cy="85" r="2.2" fill={ORANGE} stroke="none" opacity=".85" />
        {/* Antenna fins behind the helmet */}
        <path d="M43 24L40 13L43.5 12L48 21Z M52 17L53 9.5L56.5 9.5L58 15Z" fill="#c4ccd5" />
        {/* Helmet */}
        <path d="M36 44C34 26 48 13 64 13C82 13 96 26 96 44C96 52 94 58 90 64C86 72 82 80 76 84C70 86 64 82 60 76C54 70 46 64 40 58C37 54 36 49 36 44Z" fill={PLATE} strokeWidth="1.1" />
        <path d="M58 15C66 24 70 32 70 42 M82 18C79 28 83 36 95 40 M56 40C70 36 84 38 96 42 M62 62C68 70 73 76 77 83" fill="none" opacity=".7" />
        <path d="M73 24L80 23L80 27L73 28Z M86 32h3v4h-3Z" fill="#8995a2" stroke="none" />
        {/* Ear disc */}
        <circle cx="46" cy="50" r="8.5" fill={DARK} />
        <circle cx="46" cy="50" r="5.5" fill="none" stroke="#8995a2" strokeWidth="1.4" />
        <circle cx="46" cy="50" r="2" fill="#56606c" stroke="none" />
        {/* Visor band with the eye, its glow and the thinking scan */}
        <path d="M52 45C63 42 81 44 95 47L94 54C88 60 76 62 66 58C59 56 54 52 52 45Z" fill={DARK} />
        <circle ref={glow} className="cmr-glow" data-companion="eye-glow" cx="77" cy="52" r={GLOW.r} fill="url(#cmr-halo)" stroke="none" opacity={GLOW.opacity} />
        <g ref={lid} className="cmr-lid">
          <ellipse className="cmr-eye" data-companion="eye" cx="77" cy="52" rx="7" ry="3.6" transform="rotate(8 77 52)" fill="url(#cmr-iris)" stroke="none" />
        </g>
        <g clipPath="url(#cmr-visor)"><rect className="cmr-scan" x="50" y="42" width="5" height="22" fill="#9fd6ff" stroke="none" /></g>
      </g>
    </g>
  );
}
