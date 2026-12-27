import { BOT_DESIGN, BOT_LABEL } from "./bots.catalog.ts";
import { ACC, Detail, EYE_FILL, faceName, type FaceProps, INK, Ln, paletteFill, SCREEN, STICKER } from "./bot.paint.tsx";

/** Below this size the fine details (`data-detail`) are dropped. */
export const MINI_BELOW = 30;
/** From this size the face sits on a tinted disc. */
export const DISC_FROM = 96;
/** From this size the eyes blink (bots.css, off for reduced motion). */
export const BLINK_FROM = 140;

const Headset = ({ mini }: { mini: boolean }) => <>
  <Detail mini={mini}><Ln d="M32 14V6" w={2} /><circle cx={32} cy={5} r={3.6} {...STICKER} /><Ln d="M8 42q2 9 14 9" w={2} /><circle cx={22} cy={51} r={2.6} {...STICKER} />
    <path d="M30 56h4l1.8 6.5-3.8 2-3.8-2z" fill={INK} /></Detail>
  <Ln d="M11 33C11 9 53 9 53 33" /><rect x={5} y={28} width={8} height={14} rx={4} {...STICKER} /><rect x={51} y={28} width={8} height={14} rx={4} {...STICKER} />
</>;

/** The product's logo, the only robot: the manager's head with its headset; the head colour flips with the theme. Agents are people (bot.face.tsx). */
export function RobotFace({ color, size = 32, title, decorative = false, ...svg }: FaceProps) {
  const fill = paletteFill(color ?? BOT_DESIGN.manager.color);
  const mini = size < MINI_BELOW;
  const ink = { stroke: INK, strokeWidth: 2.5, strokeLinejoin: "round" } as const;
  return (
    <svg
      viewBox="0 0 64 64"
      width={size}
      height={size}
      data-bot="manager"
      data-accessory="headset"
      data-blink={size >= BLINK_FROM ? "" : undefined}
      {...faceName(decorative, title ?? `${BOT_LABEL.manager} bot`)}
      {...svg}
    >
      {size >= DISC_FROM && <circle data-disc="" cx={32} cy={32} r={31.5} fill={`color-mix(in srgb, ${fill} 16%, var(--background, transparent))`} />}
      {!mini && <rect x={19} y={53} width={26} height={11} rx={5} fill={fill} {...ink} />}
      <circle cx={10} cy={35} r={3.8} fill={ACC} {...ink} />
      <circle cx={54} cy={35} r={3.8} fill={ACC} {...ink} />
      <rect x={10} y={16} width={44} height={38} rx={12} fill={fill} {...ink} />
      <rect x={16} y={24} width={32} height={20} rx={7} fill={SCREEN} />
      <g data-eyes=""><circle cx={25.5} cy={34} r={3.4} fill={EYE_FILL} /><circle cx={38.5} cy={34} r={3.4} fill={EYE_FILL} /></g>
      <g><Headset mini={mini} /></g>
      {/* Hidden Zz: the host page may show it (the dashboard does while the owner sleeps; sleep.theme.css). */}
      {!mini && <g data-zz="" display="none" fontFamily="ui-sans-serif, system-ui, sans-serif" fontWeight={700}><text x={47} y={13} fontSize={9}>z</text><text x={53} y={8} fontSize={11}>Z</text></g>}
    </svg>
  );
}
