import type { PoolAgent } from "../../server/divisions.types.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { botIcon, botName, PRESENCE, type Presence } from "@/lib/bot.persona.ts";
import { cn } from "@/lib/cn.ts";

/** Face size in px and the text classes per BotIdentity size. */
const SIZE = {
  sm: { face: 20, name: "text-sm", line: "text-xs", gap: "gap-2" },
  md: { face: 32, name: "text-sm font-medium", line: "text-xs", gap: "gap-2" },
  lg: { face: 56, name: "text-lg font-semibold", line: "text-sm", gap: "gap-3" },
} as const;

/** Ring colour around the face per presence (offline has none). */
const RING: Record<Presence, string> = {
  idle: "ring-tone-success",
  working: "ring-tone-info",
  waiting: "ring-tone-warning",
  offline: "ring-transparent",
};

/** Props of a bot's face and name. */
export interface BotIdentityProps {
  /** Agent or role name: picks the face and the persona nickname ("coder" → Cody). */
  name: string;
  /** Muted second line: role, team or project ("Frontend manager · shop-web"). Omitted on `sm`. */
  line?: string;
  /** sm = 20px face in dense rows, md = 32px (default) in lists, lg = 56px in headers. */
  size?: keyof typeof SIZE;
  /** Coloured ring around the face; `working` pulses (unless reduced motion). The label is read out. */
  presence?: Presence;
  /** The bot runs as a manager (`main` gets the manager face). */
  manager?: boolean;
  /** The agent's chosen face (`bot:<id>:<colour>`). */
  icon?: string | null;
  /** Pool or kind, so a custom agent named like a preset keeps its own name. */
  from?: readonly PoolAgent[] | "preset" | "custom" | "external";
  /** Makes the name a link. */
  href?: string;
  /** Shown in place of the persona nickname (a manager's call name). */
  label?: string;
  className?: string;
}

/** A bot as people know it: face (with an optional presence ring), persona nickname and a muted role/project line. */
export function BotIdentity({ name, line, size = "md", presence, manager, icon, from, href, label, className }: BotIdentityProps) {
  const s = SIZE[size];
  const nickname = label ?? botName(manager && name === "main" ? "manager" : name, from);
  const Name = href ? "a" : "span";
  return (
    <span className={cn("inline-flex min-w-0 items-center", s.gap, className)} data-bot={name}>
      <span className="relative inline-flex shrink-0">
        <AgentAvatar role={name} size={s.face} manager={manager} icon={icon ?? botIcon(name)} decorative
          className={cn("rounded-full", presence && "ring-2 ring-offset-1 ring-offset-background", presence && RING[presence])} />
        {presence === "working" && <span aria-hidden className="absolute -inset-1 rounded-full ring-2 ring-tone-info/50 motion-safe:animate-pulse motion-reduce:hidden" />}
      </span>
      <span className="flex min-w-0 flex-col leading-tight">
        <Name {...(href ? { href } : {})}
          className={cn("truncate text-foreground", s.name, href && "rounded-sm underline-offset-2 outline-hidden hover:underline focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring")}>
          {nickname}
          {presence && <span className="sr-only">, {PRESENCE[presence].label}</span>}
        </Name>
        {line && size !== "sm" && <span className={cn("truncate text-muted-foreground", s.line)}>{line}</span>}
      </span>
    </span>
  );
}

