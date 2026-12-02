import type { ReactNode } from "react";
import type { AgentDetail } from "../../server/agents.types.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { AgentStatus } from "@/components/agent.card.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { personaOf } from "../../roles/roles.persona.ts";
import { sourceBadge } from "@/lib/agents.facets.ts";
import { hiredDetail, purposeText } from "@/lib/agents.owner.ts";
import { EXT_CLASSES, ROLE_CLASSES, roleColor, type RoleMeta } from "@/lib/color.tokens.ts";
import { ROLE_ICON } from "@/lib/icon.map.ts";
import { cn } from "@/lib/cn.ts";

/** Recognisable face on a tinted disc: 96 px, 56 px on phones. */
function Face({ name, icon, roles }: { name: string; icon?: string; roles?: readonly RoleMeta[] }) {
  const { slot, ext } = roleColor(name, roles);
  const hue = ext ? EXT_CLASSES[ext - 1] : slot ? ROLE_CLASSES[slot - 1] : undefined;
  return (
    <span aria-hidden className={cn("inline-flex shrink-0 items-center justify-center rounded-full border p-1.5", hue?.badge ?? "bg-muted")}>
      <span className="sm:hidden"><AgentAvatar role={name} icon={icon} size={56} decorative /></span>
      <span className="max-sm:hidden"><AgentAvatar role={name} icon={icon} size={96} decorative /></span>
    </span>
  );
}

/** Sticky header of the agent page: face, "Nickname · role" h1, tagline, state, source, model and effort, and the actions slot (Edit and "⋯"). */
export function AgentHero({ agent, roles, actions }: { agent: AgentDetail; roles?: readonly RoleMeta[]; actions?: ReactNode }) {
  const p = personaOf(agent.name, agent.kind);
  const named = p.nickname !== agent.name;
  const hired = hiredDetail(agent);
  const model = agent.pin ?? agent.model_id ?? agent.alias ?? agent.tier;
  return (
    <header className="sticky top-0 z-20 -mx-4 flex flex-col gap-3 border-b bg-background/95 px-4 py-3 backdrop-blur sm:mx-0 sm:flex-row sm:items-center sm:rounded-xl sm:border sm:px-4">
      <div className="flex min-w-0 flex-1 items-center gap-3 sm:gap-4">
        <Face name={agent.name} icon={agent.icon} roles={roles} />
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <h1 aria-label={named ? `${p.nickname}, ${agent.name}` : agent.name} className="flex flex-wrap items-baseline gap-x-2 text-xl font-semibold break-words sm:text-2xl">
            {named && <><span>{p.nickname}</span><span aria-hidden className="text-muted-foreground">·</span></>}
            <span className={cn(named && "font-mono text-base font-normal text-muted-foreground sm:text-lg")}>{agent.name}</span>
          </h1>
          <p className="line-clamp-2 max-w-prose text-sm break-words text-muted-foreground">{named ? p.tagline : purposeText(agent)}</p>
          <div className="flex flex-wrap items-center gap-1.5">
            <AgentStatus row={agent} />
            <ToneBadge tone={agent.hired_from ? "info" : "neutral"}>{sourceBadge(agent)}</ToneBadge>
            {model && <ToneBadge><span className="font-mono">{model}</span></ToneBadge>}
            {agent.effort && <ToneBadge>Effort: {agent.effort}</ToneBadge>}
            {agent.main_agent && <ToneBadge tone="info" icon={ROLE_ICON.main!}>Main agent</ToneBadge>}
          </div>
          {hired && <p className="text-xs break-words text-muted-foreground">{hired}</p>}
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2 max-sm:w-full sm:self-start">{actions}</div>}
    </header>
  );
}
