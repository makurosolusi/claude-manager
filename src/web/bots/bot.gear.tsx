import type { ReactNode } from "react";
import { extraGear } from "./bot.gear.extra.tsx";
import { ACC, Detail, EYE_LINE, INK, Ln, STICKER } from "./bot.paint.tsx";

/** The preset roles' accessories (and the default bot's ball antenna); unknown names go to the extra set. */
function presetGear(accessory: string, mini: boolean): ReactNode {
  switch (accessory) {
    case "headset": return <>
      <Detail mini={mini}><Ln d="M32 14V6" w={2} /><circle cx={32} cy={5} r={3.6} {...STICKER} /><Ln d="M8 42q2 9 14 9" w={2} /><circle cx={22} cy={51} r={2.6} {...STICKER} />
        <path d="M30 56h4l1.8 6.5-3.8 2-3.8-2z" fill={INK} /></Detail>
      <Ln d="M11 33C11 9 53 9 53 33" /><rect x={5} y={28} width={8} height={14} rx={4} {...STICKER} /><rect x={51} y={28} width={8} height={14} rx={4} {...STICKER} />
    </>;
    case "hardhat": return <>
      <path d="M13 21Q13 5 32 5Q51 5 51 21z" {...STICKER} /><rect x={8} y={18} width={48} height={6} rx={3} {...STICKER} />
      <Detail mini={mini}><rect x={28.5} y={5} width={7} height={13} rx={2} {...STICKER} /><Ln d="M58 44l-4-9" w={2} /></Detail>
    </>;
    case "dish": return <>
      <Ln d="M32 16v-4" w={2} /><path d="M20 4Q32 20 44 4z" {...STICKER} />
      <Detail mini={mini}><circle cx={32} cy={9} r={2} fill={INK} /><Ln d="M49 22q5 3 5 10" w={2} /></Detail>
    </>;
    case "headphones": return <>
      <Ln d="M12 32C12 8 52 8 52 32" w={3} /><rect x={4} y={25} width={10} height={20} rx={5} {...STICKER} /><rect x={50} y={25} width={10} height={20} rx={5} {...STICKER} />
      <Detail mini={mini}><path d="M9 31v8M55 31v8" stroke={INK} strokeWidth={2} strokeLinecap="round" /></Detail>
    </>;
    case "monocle": return <>
      <circle cx={38.5} cy={34} r={8} fill="none" stroke={INK} strokeWidth={5.5} /><circle cx={38.5} cy={34} r={8} fill="none" stroke={ACC} strokeWidth={2.5} />
      <Detail mini={mini}><Ln d="M44 40q8 6 8 16" w={1.8} /><path d="M26.5 60l3.2 3.2 6.3-6.6" fill="none" stroke={INK} strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" /></Detail>
    </>;
    case "quill": return <>
      <path d="M30 16C22 12 26 2 46 1 46 12 40 17 30 16z" {...STICKER} />
      <Detail mini={mini}><path d="M30 16 42 6" fill="none" stroke={INK} strokeWidth={1.8} strokeLinecap="round" /><path d="M27 41q5 4 10 0" {...EYE_LINE} strokeWidth={2} /></Detail>
    </>;
    case "key": return <>
      <circle cx={32} cy={8} r={5} {...STICKER} /><Ln d="M32 13v3" w={2.5} />
      <Detail mini={mini}><circle cx={32} cy={8} r={1.6} fill={INK} /><path d="M32 60 25 56v8zM32 60l7-4v8z" fill={INK} /></Detail>
    </>;
    case "helmet": return <>
      <path d="M12 24Q12 6 32 6Q52 6 52 24z" {...STICKER} /><path d="M26 7 32 -1l6 8z" {...STICKER} />
      <Detail mini={mini}><rect x={12} y={19} width={40} height={4} fill={INK} /><Ln d="M11 34v12q0 6 8 6" w={2} /></Detail>
    </>;
    case "goggles": return <>
      <Ln d="M10 21H54" w={3} /><circle cx={23} cy={14} r={7} {...STICKER} /><circle cx={41} cy={14} r={7} {...STICKER} />
      <Detail mini={mini}><circle cx={23} cy={14} r={3.2} fill={INK} /><circle cx={41} cy={14} r={3.2} fill={INK} />
        <rect x={27.5} y={57} width={9} height={9} rx={2} {...STICKER} /><path d="m29.6 61.6 1.9 2 3-3.6" fill="none" stroke={INK} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" /></Detail>
    </>;
    case "headlamp": return <>
      <Ln d="M10 23H54" w={3} /><circle cx={32} cy={13} r={6} {...STICKER} />
      <Detail mini={mini}><path d="M37 11 48 7v10z" fill={ACC} stroke={INK} strokeWidth={1.5} strokeLinejoin="round" /><ellipse cx={39} cy={60} rx={3} ry={3.6} {...STICKER} strokeWidth={1.8} />
        <Ln d="M36 58l-2-1.5M36 61h-2.6M36 63.5l-2 1.5M42 58l2-1.5M42 61h2.6M42 63.5l2 1.5" w={1} /></Detail>
    </>;
    case "pin": return <>
      <Ln d="M32 16v-3" w={2} /><path d="M32 13C24 8 24 1 32 1C40 1 40 8 32 13z" {...STICKER} />
      <Detail mini={mini}><circle cx={32} cy={6} r={1.8} fill={INK} /></Detail>
    </>;
    case "wrench": return <>
      <Ln d="M32 16V9" w={3} /><path d="M29 0c-6 2-6 9 0 11h6c6-2 6-9 0-11v5h-6z" {...STICKER} />
      <Detail mini={mini}><circle cx={32} cy={8} r={1.4} fill={INK} /></Detail>
    </>;
    case "glasses": return <>
      <Ln d="M31 33h2" w={2} />
      {[25.5, 38.5].map((x) => <g key={x} fill="none"><circle cx={x} cy={34} r={6.2} stroke={INK} strokeWidth={5} /><circle cx={x} cy={34} r={6.2} stroke={ACC} strokeWidth={2.5} /></g>)}
      <Detail mini={mini}><Ln d="M19 32l-8-3M45 32l8-3" w={2} /></Detail>
    </>;
    default: return extraGear(accessory, mini);
  }
}

/** The bot's accessory (hat, headset, antenna, ears, ...), layered over the head. `mini` drops the fine details. */
export function Accessory({ accessory, mini }: { accessory: string; mini: boolean }) {
  return <g>{presetGear(accessory, mini)}</g>;
}
