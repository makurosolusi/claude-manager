import { BotFace, parseBotRef } from "@/bots/index.ts";
import { avatarKind, avatarLabel, avatarLetter, avatarSeed, avatarTrade } from "@/lib/agent.avatar.ts";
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
  /** The agent's chosen face (`bot:<id>:<colour>`); absent or unknown = the role's own person. */
  icon?: string | null;
}

/** An agent's face: the chosen one, else the preset role's person, else the person of the trade in its name on another background,
 *  else a person picked from the name, with its first letter. */
export function AgentAvatar({ role, size = 32, className, decorative = false, manager, icon }: Props) {
  const kind = avatarKind(role, { manager });
  const chosen = parseBotRef(icon);
  return (
    <BotFace
      id={chosen?.id ?? avatarTrade(role, kind) ?? kind}
      color={chosen?.color}
      seed={chosen ? undefined : avatarSeed(role, kind)}
      size={size}
      letter={chosen ? "" : avatarLetter(role, kind)}
      title={avatarLabel(role, kind)}
      decorative={decorative}
      data-avatar={kind}
      className={cn("shrink-0", className)}
    />
  );
}
