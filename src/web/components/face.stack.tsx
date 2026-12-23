import type { PoolAgent } from "../../server/divisions.types.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { BotIdentity } from "@/components/bot.identity.tsx";
import { Popover } from "@/components/ui/popover.tsx";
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
  /** Shown as a ring in the "+N" list. */
  presence?: Presence;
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
  /** A soft pulse behind the stack: something in it is working (off with reduced motion). */
  live?: boolean;
  className?: string;
}

/** Overlapping faces with a "+N" button that lists everyone; the group is named "Label: Cody, Rita and 2 more". */
export function FaceStack({ bots, label, max = 4, size = 24, live, className }: FaceStackProps) {
  if (!bots.length) return null;
  const shown = bots.slice(0, Math.max(1, max));
  const rest = bots.length - shown.length;
  const names = shown.map((b) => botName(b.manager && b.name === "main" ? "manager" : b.name, b.from));
  const say = SAY();
  const spoken = `${label}: ${andList(rest > 0 ? [...names, say.more(rest)] : names)}`;
  return (
    <span role="group" aria-label={spoken} className={cn("relative inline-flex items-center", className)}>
      {live && <span aria-hidden className="absolute -inset-1 rounded-full bg-tone-info/20 motion-safe:animate-pulse motion-reduce:hidden" />}
      <span className="relative flex items-center">
        {shown.map((b, i) => (
          <span key={`${b.name}-${i}`} className={cn("inline-flex rounded-full ring-2 ring-background", i > 0 && "-ml-2")} title={names[i]}>
            <AgentAvatar role={b.name} icon={b.icon ?? botIcon(b.name)} manager={b.manager} size={size} decorative />
          </span>
        ))}
      </span>
      {rest > 0 && (
        <Popover label={label} trigger={(t) => (
          <button type="button" {...t} aria-label={say.all(bots.length)}
            className="group/more relative -ml-2 inline-flex items-center rounded-full outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:-my-2.5 max-sm:min-h-11 max-sm:min-w-11">
            {/* The chip keeps the face size; on a phone the button around it is the 44 px tap target (the negative margin keeps the row height). */}
            <span style={{ height: size, minWidth: size }}
              className="inline-flex items-center justify-center rounded-full bg-muted px-1.5 text-[11px] font-medium tabular-nums text-muted-foreground ring-2 ring-background group-hover/more:text-foreground">
              +{rest}
            </span>
          </button>
        )}>
          <p className="border-b px-3 py-2 text-xs font-medium text-muted-foreground">{label}</p>
          <ul className="flex max-h-72 flex-col gap-2 overflow-auto p-3">
            {bots.map((b, i) => <li key={`${b.name}-${i}`}><BotIdentity name={b.name} icon={b.icon} manager={b.manager} presence={b.presence} from={b.from} size="sm" /></li>)}
          </ul>
        </Popover>
      )}
    </span>
  );
}
