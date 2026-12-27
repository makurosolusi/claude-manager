import type { PoolAgent } from "../../server/divisions.types.ts";
import { ActFace } from "@/components/act.mark.tsx";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { hasFace, ManagerAvatar } from "@/components/manager.avatar.tsx";
import { actOfPresence, type Act } from "@/lib/act.ts";
import { botIcon, botName, PRESENCE, type Presence } from "@/lib/bot.persona.ts";
import { cn } from "@/lib/cn.ts";

/** Face size in px and the text classes per BotIdentity size. */
const SIZE = {
  sm: { face: 20, name: "text-sm", line: "text-xs", gap: "gap-2" },
  md: { face: 32, name: "text-sm font-medium", line: "text-xs", gap: "gap-2" },
  lg: { face: 56, name: "text-lg font-semibold", line: "text-sm", gap: "gap-3" },
} as const;

/** Props of a bot's face and name. */
export interface BotIdentityProps {
  /** Agent or role name: picks the face and the persona nickname ("coder" → Cody). */
  name: string;
  /** Muted second line: role, team or project ("Frontend manager · shop-web"). Omitted on `sm`. */
  line?: string;
  /** sm = 20px face in dense rows, md = 32px (default) in lists, lg = 56px in headers. */
  size?: keyof typeof SIZE;
  /** Badge on the face (none when offline); the label is read out. */
  presence?: Presence;
  /** The badge when more is known than the presence tells (paused, failed, waiting for helpers). */
  act?: Act;
  /** The bot runs as a manager (`main` gets the manager face). */
  manager?: boolean;
  /** The agent's chosen face (`bot:<id>:<colour>`). */
  icon?: string | null;
  /** The manager's own face (the record's `animal`), drawn in place of the role's face; without a known one the role's face stays. */
  animal?: string | null;
  /** Pool or kind, so a custom agent named like a preset keeps its own name. */
  from?: readonly PoolAgent[] | "preset" | "custom" | "external";
  /** Makes the name a link. */
  href?: string;
  /** Shown in place of the persona nickname (a manager's call name). */
  label?: string;
  className?: string;
}

/** A bot as people know it: face (with an optional activity badge), persona nickname and a muted role/project line. */
export function BotIdentity({ name, line, size = "md", presence, act, manager, icon, animal, from, href, label, className }: BotIdentityProps) {
  const s = SIZE[size];
  const badge = act ?? (presence && presence !== "offline" ? actOfPresence(presence) : undefined);
  const nickname = label ?? botName(manager && name === "main" ? "manager" : name, from);
  const Name = href ? "a" : "span";
  return (
    <span className={cn("inline-flex min-w-0 items-center", s.gap, className)} data-bot={name}>
      <ActFace act={badge} size={s.face}>
        {hasFace(animal)
          ? <ManagerAvatar animal={animal} call={nickname} size={s.face} decorative />
          : <AgentAvatar role={name} size={s.face} manager={manager} icon={icon ?? botIcon(name)} decorative />}
      </ActFace>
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

