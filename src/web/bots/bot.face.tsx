import type { SVGProps } from "react";
import { BOT_DESIGN, BOT_LABEL, DEFAULT_DESIGN, isBotColor, isBotId } from "./bots.catalog.ts";
import { Eyes, Mouth } from "./bot.eyes.tsx";
import { Accessory } from "./bot.gear.tsx";
import { ACC, INK, SCREEN } from "./bot.paint.tsx";

/** Below this size the fine details (`data-detail`, mouth) are dropped. */
export const MINI_BELOW = 30;
/** From this size the face sits on a tinted disc. */
export const DISC_FROM = 96;
/** From this size the eyes blink (bots.css, off for reduced motion). */
export const BLINK_FROM = 140;
const HEAD_RX = { box: 12, square: 5, round: 19 } as const;

type Props = Omit<SVGProps<SVGSVGElement>, "color"> & {
  /** One of BOT_IDS; anything else draws the default bot. */
  id: string;
  /** A palette name (BOT_COLORS, drawn with `--bot-<name>`) or any CSS colour; omitted = the bot's own colour. */
  color?: string;
  /** Pixel size (square); readable from 20 to 160. */
  size?: number;
  /** Accessible name; defaults to "<Label> bot". */
  title?: string;
  /** The name is written next to it: hide from assistive tech. */
  decorative?: boolean;
  /** Letter on the default bot's screen instead of its pill eyes. */
  letter?: string;
};

/** A robot head in the agent-avatar style: dark screen, bot-specific head, eyes, mouth and accessory; head colour flips with the theme. */
export function BotFace({ id, color, size = 32, title, decorative = false, letter = "", ...svg }: Props) {
  const known = isBotId(id);
  const design = known ? BOT_DESIGN[id] : DEFAULT_DESIGN;
  const name = color ?? design.color;
  const fill = isBotColor(name) ? `var(--bot-${name})` : name;
  const mini = size < MINI_BELOW;
  const a11y = decorative ? { "aria-hidden": true } : { role: "img", "aria-label": title ?? (known ? `${BOT_LABEL[id]} bot` : "Bot") };
  const ink = { stroke: INK, strokeWidth: 2.5, strokeLinejoin: "round" } as const;
  return (
    <svg
      viewBox="0 0 64 64"
      width={size}
      height={size}
      data-bot={known ? id : "default"}
      data-accessory={design.accessory}
      data-blink={size >= BLINK_FROM ? "" : undefined}
      {...a11y}
      {...svg}
    >
      {size >= DISC_FROM && <circle data-disc="" cx={32} cy={32} r={31.5} fill={`color-mix(in srgb, ${fill} 16%, var(--background, transparent))`} />}
      {!mini && <rect x={19} y={53} width={26} height={11} rx={5} fill={fill} {...ink} />}
      <circle cx={10} cy={35} r={3.8} fill={ACC} {...ink} />
      <circle cx={54} cy={35} r={3.8} fill={ACC} {...ink} />
      <rect x={10} y={16} width={44} height={38} rx={HEAD_RX[design.head]} fill={fill} {...ink} />
      <rect x={16} y={24} width={32} height={20} rx={7} fill={SCREEN} />
      <Eyes eyes={design.eyes} letter={mini ? "" : letter} />
      {!mini && <Mouth mouth={design.mouth} />}
      <Accessory accessory={design.accessory} mini={mini} />
      {/* Hidden Zz: the host page may show it (the dashboard does while the owner sleeps; sleep.theme.css). */}
      {!mini && <g data-zz="" display="none" fontFamily="ui-sans-serif, system-ui, sans-serif" fontWeight={700}><text x={47} y={13} fontSize={9}>z</text><text x={53} y={8} fontSize={11}>Z</text></g>}
    </svg>
  );
}
