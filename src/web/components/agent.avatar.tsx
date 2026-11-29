import { AVATAR_BADGE, avatarKind } from "@/lib/agent.avatar.ts";
import { cn } from "@/lib/cn.ts";

interface Props {
  role: string;
  /** Pixel size (square). 20 in dense rows, 32 in cards and headers, 48 on agent detail. */
  size?: number;
  className?: string;
  /** The role name is written next to it: hide from assistive tech. Never leave an avatar alone. */
  decorative?: boolean;
  /** `main` session running as a manager. */
  manager?: boolean;
}

const KIND_LABEL = (k: string) => (k === "default" ? "Agent" : k[0]!.toUpperCase() + k.slice(1));
/** Outline look: fill with the page background, stroke with the body colour. */
const OUTLINE = { className: "fill-background", stroke: "currentColor", strokeWidth: 2.5, strokeLinejoin: "round" } as const;

/** Agent character: round body, two eyes and a small role badge (tie and briefcase, hard hat and set-square, code, magnifier, flask, pencil). Coloured by `currentColor` and the page background, so it flips with the theme. */
export function AgentAvatar({ role, size = 32, className, decorative = false, manager }: Props) {
  const kind = avatarKind(role, { manager });
  const Badge = AVATAR_BADGE[kind];
  const a11y = decorative ? { "aria-hidden": true } : { role: "img", "aria-label": `${KIND_LABEL(kind)} avatar` };
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} data-avatar={kind} className={cn("shrink-0 text-foreground", className)} {...a11y}>
      <circle cx="30" cy="35" r="24" fill="currentColor" />
      <rect x="21" y="25" width="6" height="11" rx="3" className="fill-background" />
      <rect x="33" y="25" width="6" height="11" rx="3" className="fill-background" />
      {kind === "architect" && <path data-badge="hardhat" d="M10 25a20 17 0 0 1 40 0zM27 8h6v11h-6z" {...OUTLINE} />}
      {kind === "manager" && <path data-badge="tie" d="M27 47h6l2 4-5 8-5-8z" {...OUTLINE} />}
      {Badge && (
        <g data-badge="corner">
          <circle cx="49" cy="49" r="11" {...OUTLINE} />
          <Badge x={42} y={42} width={14} height={14} strokeWidth={2.5} />
        </g>
      )}
    </svg>
  );
}
