import type { ReactNode } from "react";
import type { AgentDetail } from "../../server/agents.types.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { AgentStatus, OwnerBadge } from "@/components/agent.card.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { personaOf } from "../../roles/roles.persona.ts";
import { hiredDetail, purposeText } from "@/lib/agents.owner.ts";
import { EXT_CLASSES, ROLE_CLASSES, roleColor, type RoleMeta } from "@/lib/color.tokens.ts";
import { ROLE_ICON } from "@/lib/icon.map.ts";
import { cn } from "@/lib/cn.ts";

/** Big recognisable face (160 px, 96 on phones) on a tinted disc. */
function Face({ name, icon, roles }: { name: string; icon?: string; roles?: readonly RoleMeta[] }) {
  const { slot, ext } = roleColor(name, roles);
  const hue = ext ? EXT_CLASSES[ext - 1] : slot ? ROLE_CLASSES[slot - 1] : undefined;
  return (
    <span aria-hidden className={cn("inline-flex shrink-0 items-center justify-center rounded-full border p-2", hue?.badge ?? "bg-muted")}>
      <span className="sm:hidden"><AgentAvatar role={name} icon={icon} size={96} decorative /></span>
      <span className="max-sm:hidden"><AgentAvatar role={name} icon={icon} size={160} decorative /></span>
    </span>
  );
}

/** Detail header: face, "Nickname · role" h1, tagline, character line, chips, and the actions slot. */
export function AgentHero({ agent, roles, actions }: { agent: AgentDetail; roles?: readonly RoleMeta[]; actions?: ReactNode }) {
  const p = personaOf(agent.name, agent.kind);
  const named = p.nickname !== agent.name;
  const hired = hiredDetail(agent);
  const model = agent.pin ?? agent.model_id ?? agent.alias ?? agent.tier;
  return (
    <header className="flex flex-col gap-4 sm:flex-row sm:items-center">
      <Face name={agent.name} icon={agent.icon} roles={roles} />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <h1 aria-label={named ? `${p.nickname}, ${agent.name}` : agent.name} className="flex flex-wrap items-baseline gap-x-2 text-2xl font-semibold break-words">
          {named && <><span>{p.nickname}</span><span aria-hidden className="text-muted-foreground">·</span></>}
          <span className={cn(named && "font-mono text-lg font-normal text-muted-foreground")}>{agent.name}</span>
        </h1>
        <p className="max-w-prose text-sm break-words">{named ? p.tagline : purposeText(agent)}</p>
        {p.tone && <p className="text-xs text-muted-foreground">Character: {p.tone}</p>}
        {named && <p className="max-w-prose text-sm break-words text-muted-foreground">{purposeText(agent)}</p>}
        <div className="flex flex-wrap items-center gap-2">
          <AgentStatus row={agent} />
          <OwnerBadge row={agent} />
          {model && <ToneBadge><span className="font-mono">{model}</span></ToneBadge>}
          {agent.effort && <ToneBadge>Effort: {agent.effort}</ToneBadge>}
          {agent.main_agent && <ToneBadge tone="info" icon={ROLE_ICON.main!}>Main agent</ToneBadge>}
        </div>
        {hired && <p className="text-xs break-words text-muted-foreground">{hired}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2 max-sm:w-full sm:self-start">{actions}</div>}
    </header>
  );
}
