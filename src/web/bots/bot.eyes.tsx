import type { ReactNode } from "react";
import type { BotMouth } from "./bots.catalog.ts";
import { ACC, EYE, EYE_FILL, EYE_LINE, INK, INK_LINE, SCREEN } from "./bot.paint.tsx";

const L = 25.5, R = 38.5;
const ring = { fill: "none", stroke: EYE_FILL, strokeWidth: 2.4 } as const;
const star4 = (x: number) => `M${x} 29.5L${x + 1.3} 32.7L${x + 4.5} 34L${x + 1.3} 35.3L${x} 38.5L${x - 1.3} 35.3L${x - 4.5} 34L${x - 1.3} 32.7Z`;
const heart = (x: number) => `M${x} 38l-3.8-3.8a2.2 2.2 0 0 1 3.8-3.1a2.2 2.2 0 0 1 3.8 3.1z`;
const cross = (x: number) => `M${x - 2.8} 31.2l5.6 5.6M${x + 2.8} 31.2l-5.6 5.6`;

/** Eyes on the 32x20 screen (centre 32,34); each kind has its own shape. `letter` replaces the pill eyes of a default bot. */
export function Eyes({ eyes, letter }: { eyes: string; letter: string }) {
  let shapes: ReactNode;
  switch (eyes) {
    case "round": shapes = <><circle cx={L} cy={34} r={3.4} {...EYE} /><circle cx={R} cy={34} r={3.4} {...EYE} /></>; break;
    case "square": shapes = <><rect x={22} y={31} width={7} height={7} rx={1.2} {...EYE} /><rect x={35} y={31} width={7} height={7} rx={1.2} {...EYE} /></>; break;
    case "lens": shapes = <><circle cx={L} cy={34} r={5} fill="none" stroke={EYE_FILL} strokeWidth={2.2} /><circle cx={L} cy={34} r={1.8} {...EYE} /><circle cx={R} cy={34} r={3} {...EYE} /></>; break;
    case "chevrons": shapes = <><path d="M28.5 29.5 23 34l5.5 4.5" {...EYE_LINE} /><path d="M35.5 29.5 41 34l-5.5 4.5" {...EYE_LINE} /></>; break;
    case "brow": shapes = <><circle cx={L} cy={35} r={3.2} {...EYE} /><circle cx={R} cy={35} r={3.2} {...EYE} /><path d="M33.5 28.5l9-2.5" {...EYE_LINE} /></>; break;
    case "happy": shapes = <><path d="M22 36c1.2-5 6.8-5 8 0" {...EYE_LINE} /><path d="M34 36c1.2-5 6.8-5 8 0" {...EYE_LINE} /></>; break;
    case "sleepy": shapes = <><path d="M22.1 34h6.8a3.4 3.4 0 0 1-6.8 0z" {...EYE} /><path d="M35.1 34h6.8a3.4 3.4 0 0 1-6.8 0z" {...EYE} /></>; break;
    case "tall": shapes = <><rect x={23} y={29} width={5} height={10} rx={2.5} {...EYE} /><rect x={36} y={29} width={5} height={10} rx={2.5} {...EYE} /></>; break;
    case "ring": shapes = <><circle cx={L} cy={34} r={3.6} {...ring} /><circle cx={R} cy={34} r={3.6} {...ring} /></>; break;
    case "squint": shapes = <><circle cx={L} cy={34} r={3.4} {...EYE} /><path d="M35 31.5l7 2.5-7 2.5" {...EYE_LINE} /></>; break;
    case "dots": shapes = <><circle cx={L} cy={34} r={2.2} {...EYE} /><circle cx={R} cy={34} r={2.2} {...EYE} /></>; break;
    case "angry": shapes = <><circle cx={L} cy={35.5} r={2.8} {...EYE} /><circle cx={R} cy={35.5} r={2.8} {...EYE} /><path d="M21.5 29.5l7 2.5M42.5 29.5l-7 2.5" {...EYE_LINE} /></>; break;
    case "star": shapes = <><path d={star4(L)} {...EYE} /><path d={star4(R)} {...EYE} /></>; break;
    case "visor": shapes = <><rect x={20} y={31} width={24} height={6} rx={3} {...EYE} /><rect x={22.5} y={32.4} width={5} height={1.6} rx={0.8} fill={SCREEN} opacity={0.5} /></>; break;
    case "wave": shapes = <path d="M21 34.5q2.25-3.5 4.5 0t4.5 0M34 34.5q2.25-3.5 4.5 0t4.5 0" {...EYE_LINE} />; break;
    case "wink": shapes = <><circle cx={L} cy={34} r={3.4} {...EYE} /><path d="M35 35.5c1.5-3 5.5-3 7 0" {...EYE_LINE} /></>; break;
    case "dash": shapes = <path d="M22 34h7M35 34h7" {...EYE_LINE} strokeWidth={3} />; break;
    case "cyclops": shapes = <><circle cx={32} cy={34} r={6.5} {...ring} /><circle cx={32} cy={34} r={2.8} {...EYE} /></>; break;
    case "x": shapes = <path d={`${cross(L)}${cross(R)}`} {...EYE_LINE} />; break;
    case "heart": shapes = <><path d={heart(L)} {...EYE} /><path d={heart(R)} {...EYE} /></>; break;
    default: shapes = letter
      ? <text x={32} y={40} textAnchor="middle" fontSize={17} fontWeight={700} fontFamily="ui-sans-serif, system-ui, sans-serif" {...EYE}>{letter}</text>
      : <><rect x={23} y={30} width={5} height={8} rx={2.5} {...EYE} /><rect x={36} y={30} width={5} height={8} rx={2.5} {...EYE} /></>;
  }
  return <g data-eyes="">{shapes}</g>;
}

/** Mouth on the head below the screen (y 46-52), ink on the head colour. */
export function Mouth({ mouth }: { mouth: BotMouth }) {
  switch (mouth) {
    case "grille": return <path data-mouth="grille" d="M27 47.5v3.5M32 47.5v3.5M37 47.5v3.5" {...INK_LINE} />;
    case "smile": return <path data-mouth="smile" d="M27 47.5q5 4 10 0" {...INK_LINE} />;
    case "teeth": return <g data-mouth="teeth"><rect x={26} y={47} width={12} height={4.5} rx={1.2} fill={ACC} stroke={INK} strokeWidth={1.6} /><path d="M30 47v4.5M34 47v4.5" stroke={INK} strokeWidth={1.2} /></g>;
    case "o": return <circle data-mouth="o" cx={32} cy={49.5} r={2.2} fill={INK} />;
    default: return null;
  }
}
