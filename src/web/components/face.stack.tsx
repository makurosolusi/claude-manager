import type { PoolAgent } from "../../server/divisions.types.ts";
import { ActFace } from "@/components/act.mark.tsx";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { BotIdentity } from "@/components/bot.identity.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { actOfPresence, type Act } from "@/lib/act.ts";
import { andList, botIcon, botName, type Presence } from "@/lib/bot.persona.ts";
import { cn } from "@/lib/cn.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ more: (n: number) => `${n} more`, all: (n: number) => `Show all ${n}` }, { more: (n) => `${n} lagi`, all: (n) => `Tampilkan semua ${n}` });

/** One face in a stack. */
export interface StackBot {
  /** Agent or role name (face and nickname). */
  name: string;
  /** Chosen face (`bot:<id>:<colour>`). */
  icon?: string | null;
  /** Runs as a manager. */
  manager?: boolean;
  /** Badge on the face while it works or waits; the "+N" list shows idle too. */
  presence?: Presence;
  /** The badge when more is known than the presence tells (paused). */
  act?: Act;
  /** Pool or kind, so a custom agent named like a preset keeps its own name. */
  from?: readonly PoolAgent[] | "preset" | "custom" | "external";
}

/** Props of overlapping faces. */
export interface FaceStackProps {
  bots: readonly StackBot[];
  /** What the group is, for screen readers and the popover ("Frontend team", "Working now"). */
  label: string;
  /** Faces shown before "+N" (default 4). */
  max?: number;
  /** Face size in px (default 24). */
  size?: number;
  className?: string;
}

const stackAct = ({ act, presence: p }: StackBot) => act ?? (p === "working" || p === "waiting" ? actOfPresence(p) : undefined);

/** A stacked face sits on an opaque tile of its own shape, so the face behind does not show through a dimmed one; the caller picks the ring colour. */
export const STACK_FACE = "rounded-[26%] bg-muted ring-2";
/** How far a stacked face covers the one before it: a quarter of its width. */
export const stackOverlap = (size: number): number => -Math.round(size / 4);

/** Overlapping faces with a "+N" button that lists everyone; the group is named "Label: Cody, Rita and 2 more". */
export function FaceStack({ bots, label, max = 4, size = 24, className }: FaceStackProps) {
  if (!bots.length) return null;
  const shown = bots.slice(0, Math.max(1, max));
  const rest = bots.length - shown.length;
  const names = shown.map((b) => botName(b.manager && b.name === "main" ? "manager" : b.name, b.from));
  const say = SAY();
  const spoken = `${label}: ${andList(rest > 0 ? [...names, say.more(rest)] : names)}`;
  return (
    <span role="group" aria-label={spoken} className={cn("relative inline-flex items-center", className)}>
      {/* Earlier faces lie on top, so the next one does not cover their badge. */}
      <span className="relative isolate flex items-center">
        {shown.map((b, i) => (
          <span key={`${b.name}-${i}`} style={{ zIndex: shown.length - i, marginLeft: i > 0 ? stackOverlap(size) : undefined }} className={cn("relative inline-flex ring-background", STACK_FACE)} title={names[i]}>
            <ActFace act={stackAct(b)} size={size}>
              <AgentAvatar role={b.name} icon={b.icon ?? botIcon(b.name)} manager={b.manager} size={size} decorative />
            </ActFace>
          </span>
        ))}
      </span>
      {rest > 0 && (
        <Popover label={label} trigger={(t) => (
          <button type="button" {...t} aria-label={say.all(bots.length)} style={{ marginLeft: stackAct(shown.at(-1)!) ? undefined : stackOverlap(size) }}
            className={cn("group/more relative inline-flex items-center rounded-full outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:-my-2.5 max-sm:min-h-11 max-sm:min-w-11", stackAct(shown.at(-1)!) && "ml-1")}>
            {/* The chip keeps the face size; on a phone the button around it is the 44 px tap target (the negative margin keeps the row height). */}
            <span style={{ height: size, minWidth: size }}
              className="inline-flex items-center justify-center rounded-full bg-muted px-1.5 text-[11px] font-medium tabular-nums text-muted-foreground ring-2 ring-background group-hover/more:text-foreground">
              +{rest}
            </span>
          </button>
        )}>
          <p className="border-b px-3 py-2 text-xs font-medium text-muted-foreground">{label}</p>
          <ul className="flex max-h-72 flex-col gap-2 overflow-auto p-3">
            {bots.map((b, i) => <li key={`${b.name}-${i}`}><BotIdentity name={b.name} icon={b.icon} manager={b.manager} presence={b.presence} act={b.act} from={b.from} size="sm" /></li>)}
          </ul>
        </Popover>
      )}
    </span>
  );
}
