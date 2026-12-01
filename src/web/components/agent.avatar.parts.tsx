import type { ReactNode } from "react";
import type { AvatarKind } from "@/lib/agent.avatar.ts";

/** Sticker look: light fill, dark outline, so accessories read on any head colour, disc or page background in both themes. */
const STICKER = { fill: "var(--bot-acc)", stroke: "var(--bot-ink)", strokeWidth: 2.5, strokeLinejoin: "round" } as const;
const EYE = { fill: "var(--bot-eye)" } as const;
const EYE_LINE = { fill: "none", stroke: "var(--bot-eye)", strokeWidth: 2.5, strokeLinecap: "round", strokeLinejoin: "round" } as const;

/** Line-only accessory: a dark outline under a light stroke, same sticker look as the filled shapes. */
function Ln({ d, w = 2.5 }: { d: string; w?: number }) {
  return (
    <g fill="none" strokeLinecap="round" strokeLinejoin="round">
      <path d={d} stroke="var(--bot-ink)" strokeWidth={w + 3} />
      <path d={d} stroke="var(--bot-acc)" strokeWidth={w} />
    </g>
  );
}

/** Fine shapes, dropped for small sizes (`mini`) so the silhouette stays clean. */
function Detail({ mini, children }: { mini: boolean; children: ReactNode }) {
  return mini ? null : <g data-detail="">{children}</g>;
}

/** Eyes on the 32x20 screen (centre 32,34); each kind has its own shape. `letter` replaces the pill eyes of a default bot. */
export function Eyes({ eyes, letter }: { eyes: string; letter: string }) {
  const L = 25.5, R = 38.5;
  let shapes: ReactNode;
  switch (eyes) {
    case "round": shapes = <><circle cx={L} cy={34} r={3.4} {...EYE} /><circle cx={R} cy={34} r={3.4} {...EYE} /></>; break;
    case "square": shapes = <><rect x={22} y={31} width={7} height={7} rx={1.2} {...EYE} /><rect x={35} y={31} width={7} height={7} rx={1.2} {...EYE} /></>; break;
    case "lens": shapes = <><circle cx={L} cy={34} r={5} fill="none" stroke="var(--bot-eye)" strokeWidth={2.2} /><circle cx={L} cy={34} r={1.8} {...EYE} /><circle cx={R} cy={34} r={3} {...EYE} /></>; break;
    case "chevrons": shapes = <><path d="M28.5 29.5 23 34l5.5 4.5" {...EYE_LINE} /><path d="M35.5 29.5 41 34l-5.5 4.5" {...EYE_LINE} /></>; break;
    case "brow": shapes = <><circle cx={L} cy={35} r={3.2} {...EYE} /><circle cx={R} cy={35} r={3.2} {...EYE} /><path d="M33.5 28.5l9-2.5" {...EYE_LINE} /></>; break;
    case "happy": shapes = <><path d="M22 36c1.2-5 6.8-5 8 0" {...EYE_LINE} /><path d="M34 36c1.2-5 6.8-5 8 0" {...EYE_LINE} /></>; break;
    case "sleepy": shapes = <><path d="M22.1 34h6.8a3.4 3.4 0 0 1-6.8 0z" {...EYE} /><path d="M35.1 34h6.8a3.4 3.4 0 0 1-6.8 0z" {...EYE} /></>; break;
    case "tall": shapes = <><rect x={23} y={29} width={5} height={10} rx={2.5} {...EYE} /><rect x={36} y={29} width={5} height={10} rx={2.5} {...EYE} /></>; break;
    case "ring": shapes = <><circle cx={L} cy={34} r={3.6} fill="none" stroke="var(--bot-eye)" strokeWidth={2.4} /><circle cx={R} cy={34} r={3.6} fill="none" stroke="var(--bot-eye)" strokeWidth={2.4} /></>; break;
    case "squint": shapes = <><circle cx={L} cy={34} r={3.4} {...EYE} /><path d="M35 31.5l7 2.5-7 2.5" {...EYE_LINE} /></>; break;
    default: shapes = letter
      ? <text x={32} y={40} textAnchor="middle" fontSize={17} fontWeight={700} fontFamily="ui-sans-serif, system-ui, sans-serif" {...EYE}>{letter}</text>
      : <><rect x={23} y={30} width={5} height={8} rx={2.5} {...EYE} /><rect x={36} y={30} width={5} height={8} rx={2.5} {...EYE} /></>;
  }
  return <g data-eyes="">{shapes}</g>;
}

/** The role's accessory (hat, headset, antenna, monocle, ...) and chest mark, layered over the head. `mini` drops the fine details. */
export function Accessory({ kind, mini }: { kind: AvatarKind; mini: boolean }) {
  let g: ReactNode;
  switch (kind) {
    case "manager": g = <>
      <Detail mini={mini}><Ln d="M32 14V6" w={2} /><circle cx={32} cy={5} r={3.6} {...STICKER} /><Ln d="M8 42q2 9 14 9" w={2} /><circle cx={22} cy={51} r={2.6} {...STICKER} />
        <path d="M30 56h4l1.8 6.5-3.8 2-3.8-2z" fill="var(--bot-ink)" /></Detail>
      <Ln d="M11 33C11 9 53 9 53 33" /><rect x={5} y={28} width={8} height={14} rx={4} {...STICKER} /><rect x={51} y={28} width={8} height={14} rx={4} {...STICKER} />
    </>; break;
    case "architect": g = <>
      <path d="M13 21Q13 5 32 5Q51 5 51 21z" {...STICKER} /><rect x={8} y={18} width={48} height={6} rx={3} {...STICKER} />
      <Detail mini={mini}><rect x={28.5} y={5} width={7} height={13} rx={2} {...STICKER} /><Ln d="M58 44l-4-9" w={2} /></Detail>
    </>; break;
    case "researcher": g = <>
      <Ln d="M32 16v-4" w={2} /><path d="M20 4Q32 20 44 4z" {...STICKER} />
      <Detail mini={mini}><circle cx={32} cy={9} r={2} fill="var(--bot-ink)" /><Ln d="M49 22q5 3 5 10" w={2} /></Detail>
    </>; break;
    case "coder": g = <>
      <Ln d="M12 32C12 8 52 8 52 32" w={3} /><rect x={4} y={25} width={10} height={20} rx={5} {...STICKER} /><rect x={50} y={25} width={10} height={20} rx={5} {...STICKER} />
      <Detail mini={mini}><path d="M9 31v8M55 31v8" stroke="var(--bot-ink)" strokeWidth={2} strokeLinecap="round" /></Detail>
    </>; break;
    case "reviewer": g = <>
      <circle cx={38.5} cy={34} r={8} fill="none" stroke="var(--bot-ink)" strokeWidth={5.5} /><circle cx={38.5} cy={34} r={8} fill="none" stroke="var(--bot-acc)" strokeWidth={2.5} />
      <Detail mini={mini}><Ln d="M44 40q8 6 8 16" w={1.8} /><path d="M26.5 60l3.2 3.2 6.3-6.6" fill="none" stroke="var(--bot-ink)" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" /></Detail>
    </>; break;
    case "writer": g = <>
      <path d="M30 16C22 12 26 2 46 1 46 12 40 17 30 16z" {...STICKER} />
      <Detail mini={mini}><path d="M30 16 42 6" fill="none" stroke="var(--bot-ink)" strokeWidth={1.8} strokeLinecap="round" /><path d="M27 41q5 4 10 0" {...EYE_LINE} strokeWidth={2} /></Detail>
    </>; break;
    case "steward": g = <>
      <circle cx={32} cy={8} r={5} {...STICKER} /><Ln d="M32 13v3" w={2.5} />
      <Detail mini={mini}><circle cx={32} cy={8} r={1.6} fill="var(--bot-ink)" /><path d="M32 60 25 56v8zM32 60l7-4v8z" fill="var(--bot-ink)" /></Detail>
    </>; break;
    case "releaser": g = <>
      <path d="M12 24Q12 6 32 6Q52 6 52 24z" {...STICKER} /><path d="M26 7 32 -1l6 8z" {...STICKER} />
      <Detail mini={mini}><rect x={12} y={19} width={40} height={4} fill="var(--bot-ink)" /><Ln d="M11 34v12q0 6 8 6" w={2} /></Detail>
    </>; break;
    case "tester": g = <>
      <Ln d="M10 21H54" w={3} /><circle cx={23} cy={14} r={7} {...STICKER} /><circle cx={41} cy={14} r={7} {...STICKER} />
      <Detail mini={mini}><circle cx={23} cy={14} r={3.2} fill="var(--bot-ink)" /><circle cx={41} cy={14} r={3.2} fill="var(--bot-ink)" />
        <rect x={27.5} y={57} width={9} height={9} rx={2} {...STICKER} /><path d="m29.6 61.6 1.9 2 3-3.6" fill="none" stroke="var(--bot-ink)" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" /></Detail>
    </>; break;
    case "debugger": g = <>
      <Ln d="M10 23H54" w={3} /><circle cx={32} cy={13} r={6} {...STICKER} />
      <Detail mini={mini}><path d="M37 11 48 7v10z" fill="var(--bot-acc)" stroke="var(--bot-ink)" strokeWidth={1.5} strokeLinejoin="round" /><ellipse cx={39} cy={60} rx={3} ry={3.6} {...STICKER} strokeWidth={1.8} />
        <Ln d="M36 58l-2-1.5M36 61h-2.6M36 63.5l-2 1.5M42 58l2-1.5M42 61h2.6M42 63.5l2 1.5" w={1} /></Detail>
    </>; break;
    default: g = <><Ln d="M32 16V9" w={2} /><circle cx={32} cy={7} r={3.4} {...STICKER} /></>;
  }
  return <g>{g}</g>;
}
