import { extraGear } from "./bot.gear.extra.tsx";
import { Detail, INK, Ln, STICKER } from "./bot.paint.tsx";

/** The manager's headset, part of the logo. */
const Headset = ({ mini }: { mini: boolean }) => <>
  <Detail mini={mini}><Ln d="M32 14V6" w={2} /><circle cx={32} cy={5} r={3.6} {...STICKER} /><Ln d="M8 42q2 9 14 9" w={2} /><circle cx={22} cy={51} r={2.6} {...STICKER} />
    <path d="M30 56h4l1.8 6.5-3.8 2-3.8-2z" fill={INK} /></Detail>
  <Ln d="M11 33C11 9 53 9 53 33" /><rect x={5} y={28} width={8} height={14} rx={4} {...STICKER} /><rect x={51} y={28} width={8} height={14} rx={4} {...STICKER} />
</>;

/** The robot's accessory (hat, headset, antenna, ears, ...), layered over the head. `mini` drops the fine details. */
export function Accessory({ accessory, mini }: { accessory: string; mini: boolean }) {
  return <g>{accessory === "headset" ? <Headset mini={mini} /> : extraGear(accessory, mini)}</g>;
}
