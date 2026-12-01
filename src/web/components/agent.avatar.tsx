import { Accessory, Eyes } from "@/components/agent.avatar.parts.tsx";
import { AVATAR_FACE, avatarKind, avatarLabel, avatarLetter, botFill } from "@/lib/agent.avatar.ts";
import { cn } from "@/lib/cn.ts";

interface Props {
  role: string;
  /** Pixel size (square). 20 in dense rows, 40 in hierarchy, 96 on list cards, 160 on the detail hero. */
  size?: number;
  className?: string;
  /** The role name is written next to it: hide from assistive tech. Never leave an avatar alone. */
  decorative?: boolean;
  /** `main` session running as a manager. */
  manager?: boolean;
}

/** Below this size the fine details (`data-detail`) are dropped. */
const MINI_BELOW = 30;
/** From this size the avatar sits on a tinted disc. */
const DISC_FROM = 96;
/** From this size the eyes blink (CSS, off for reduced motion). */
const BLINK_FROM = 140;

/** Agent bot: a robot head with a dark screen, a role-specific eye shape and accessory. Head colour comes from the `--bot-*` tokens, so it flips with the theme. */
export function AgentAvatar({ role, size = 32, className, decorative = false, manager }: Props) {
  const kind = avatarKind(role, { manager });
  const face = AVATAR_FACE[kind];
  const mini = size < MINI_BELOW;
  const a11y = decorative ? { "aria-hidden": true } : { role: "img", "aria-label": avatarLabel(role, kind) };
  const ink = { stroke: "var(--bot-ink)", strokeWidth: 2.5 } as const;
  return (
    <svg
      viewBox="0 0 64 64"
      width={size}
      height={size}
      data-avatar={kind}
      data-accessory={face.accessory}
      data-blink={size >= BLINK_FROM ? "" : undefined}
      className={cn("shrink-0", className)}
      {...a11y}
    >
      {size >= DISC_FROM && <circle data-disc="" cx={32} cy={32} r={31.5} fill={`var(--bot-${kind}-bg)`} />}
      {!mini && <rect x={19} y={53} width={26} height={11} rx={5} fill={botFill(role, kind)} {...ink} strokeLinejoin="round" />}
      <circle cx={10} cy={35} r={3.8} fill="var(--bot-acc)" {...ink} />
      <circle cx={54} cy={35} r={3.8} fill="var(--bot-acc)" {...ink} />
      <rect x={10} y={16} width={44} height={38} rx={12} fill={botFill(role, kind)} {...ink} strokeLinejoin="round" />
      <rect x={16} y={24} width={32} height={20} rx={7} fill="var(--bot-screen)" />
      <Eyes eyes={face.eyes} letter={mini ? "" : avatarLetter(role, kind)} />
      <Accessory kind={kind} mini={mini} />
    </svg>
  );
}
