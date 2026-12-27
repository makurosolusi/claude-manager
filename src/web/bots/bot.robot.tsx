import { BOT_DESIGN, BOT_LABEL, ROBOT_LOOK, type RobotId } from "./bots.catalog.ts";
import { Eyes, Mouth } from "./bot.eyes.tsx";
import { Accessory } from "./bot.gear.tsx";
import { ACC, faceName, type FaceProps, INK, paletteFill, SCREEN } from "./bot.paint.tsx";

/** Below this size the fine details (`data-detail`, mouth) are dropped. */
export const MINI_BELOW = 30;
/** From this size the face sits on a tinted disc. */
export const DISC_FROM = 96;
/** From this size the eyes blink (bots.css, off for reduced motion). */
export const BLINK_FROM = 140;
const HEAD_RX = { box: 12, square: 5, round: 19 } as const;

/** A robot head: dark screen, own head, eyes, mouth and accessory; the head colour flips with the theme. Without an id it is the manager's robot, the product's logo. */
export function RobotFace({ id = "manager", color, size = 32, title, decorative = false, ...svg }: FaceProps & { id?: RobotId }) {
  const look = ROBOT_LOOK[id];
  const fill = paletteFill(color ?? BOT_DESIGN[id].color);
  const mini = size < MINI_BELOW;
  const ink = { stroke: INK, strokeWidth: 2.5, strokeLinejoin: "round" } as const;
  return (
    <svg
      viewBox="0 0 64 64"
      width={size}
      height={size}
      data-bot={id}
      data-accessory={look.accessory}
      data-blink={size >= BLINK_FROM ? "" : undefined}
      {...faceName(decorative, title ?? `${BOT_LABEL[id]} bot`)}
      {...svg}
    >
      {size >= DISC_FROM && <circle data-disc="" cx={32} cy={32} r={31.5} fill={`color-mix(in srgb, ${fill} 16%, var(--background, transparent))`} />}
      {!mini && <rect x={19} y={53} width={26} height={11} rx={5} fill={fill} {...ink} />}
      <circle cx={10} cy={35} r={3.8} fill={ACC} {...ink} />
      <circle cx={54} cy={35} r={3.8} fill={ACC} {...ink} />
      <rect x={10} y={16} width={44} height={38} rx={HEAD_RX[look.head]} fill={fill} {...ink} />
      <rect x={16} y={24} width={32} height={20} rx={7} fill={SCREEN} />
      <Eyes eyes={look.eyes} />
      {!mini && <Mouth mouth={look.mouth} />}
      <Accessory accessory={look.accessory} mini={mini} />
      {/* Hidden Zz: the host page may show it (the dashboard does while the owner sleeps; sleep.theme.css). */}
      {!mini && <g data-zz="" display="none" fontFamily="ui-sans-serif, system-ui, sans-serif" fontWeight={700}><text x={47} y={13} fontSize={9}>z</text><text x={53} y={8} fontSize={11}>Z</text></g>}
    </svg>
  );
}
