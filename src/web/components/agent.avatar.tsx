import { BotFace, parseBotRef } from "@/bots/index.ts";
import { avatarKind, avatarLabel, avatarLetter, botFill } from "@/lib/agent.avatar.ts";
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
  /** The agent's chosen face (`bot:<id>:<colour>`); absent or unknown = the role's own bot. */
  icon?: string | null;
}

/** Agent bot: the chosen face, else the preset's own bot, else the default bot with the agent's first letter in its hashed colour. */
export function AgentAvatar({ role, size = 32, className, decorative = false, manager, icon }: Props) {
  const kind = avatarKind(role, { manager });
  const chosen = parseBotRef(icon);
  return (
    <BotFace
      id={chosen?.id ?? kind}
      color={chosen?.color ?? botFill(role, kind)}
      size={size}
      letter={chosen ? "" : avatarLetter(role, kind)}
      title={avatarLabel(role, kind)}
      decorative={decorative}
      data-avatar={kind}
      className={cn("shrink-0", className)}
    />
  );
}
