import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { EXT_CLASSES, ROLE_CLASSES, roleColor, type RoleMeta } from "@/lib/color.tokens.ts";

/** Role = avatar + name. Presets: tinted fixed hue + own avatar badge; main/subagent: neutral; custom roles and external agents: outline + default avatar. */
export function RoleBadge({ role, roles }: { role: string; roles?: readonly RoleMeta[] }) {
  const { slot, ext } = roleColor(role, roles);
  const hue = ext ? EXT_CLASSES[ext - 1] : slot ? ROLE_CLASSES[slot - 1] : undefined;
  return (
    <ToneBadge hue={hue} lead={<AgentAvatar role={role} size={16} decorative />}>
      {role}
    </ToneBadge>
  );
}
