import type { ReactNode } from "react";
import type { AgentDetail } from "../../server/agents.types.ts";
import type { DivisionsResponse } from "../../server/divisions.types.ts";
import type { ManagersList } from "../../server/managers.types.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { AgentStatus } from "@/components/agent.card.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { StatusPill } from "@/components/status.pill.tsx";
import { divisionIdsOf } from "@/lib/agents.facets.ts";
import { liveLine, useLiveBots } from "@/lib/agents.live.ts";
import { useApi } from "@/lib/api.client.ts";
import { personaFor } from "@/lib/bot.persona.ts";
import { accentText } from "@/lib/division.accent.ts";
import { iconOf } from "@/lib/divisions.view.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { sourceBadge, sourceKey } from "@/lib/agents.facets.ts";
import { hiredDetail, purposeText } from "@/lib/agents.owner.ts";
import { EXT_CLASSES, ROLE_CLASSES, roleColor, type RoleMeta } from "@/lib/color.tokens.ts";
import { ROLE_ICON, SOURCE_ICON } from "@/lib/icon.map.ts";
import { cn } from "@/lib/cn.ts";
import { CHIP_FILL } from "@/lib/chip.style.ts";
import { personaText } from "@/lib/persona.text.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { mainAgent: "Main agent", onTeams: "On teams" },
  { mainAgent: "Agent utama", onTeams: "Ada di tim" },
);

/** Recognisable face on a tinted disc: 96 px, 56 px on phones. */
function Face({ name, icon, roles }: { name: string; icon?: string; roles?: readonly RoleMeta[] }) {
  const { slot, ext } = roleColor(name, roles);
  const hue = ext ? EXT_CLASSES[ext - 1] : slot ? ROLE_CLASSES[slot - 1] : undefined;
  return (
    <span aria-hidden className={cn("inline-flex shrink-0 items-center justify-center rounded-full p-1.5", hue?.badge ?? "bg-muted")}>
      <span className="sm:hidden"><AgentAvatar role={name} icon={icon} size={56} decorative /></span>
      <span className="max-sm:hidden"><AgentAvatar role={name} icon={icon} size={96} decorative /></span>
    </span>
  );
}

const CHIP = cn("inline-flex min-h-6 items-center gap-1.5 rounded-full px-2 text-xs outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11", CHIP_FILL);

/** Sticky header of the agent page: face, "Nickname · role" h1, tagline, one status (live work first), the teams it is on, and the actions slot (Edit and "⋯"). Model and effort live on their tab. */
export function AgentHero({ agent, roles, actions }: { agent: AgentDetail; roles?: readonly RoleMeta[]; actions?: ReactNode }) {
  const p = personaFor(agent.name, agent.kind);
  const named = p.nickname !== agent.name;
  const hired = hiredDetail(agent);
  const teams = useApi<DivisionsResponse>("/api/divisions").data?.items ?? [];
  const live = useLiveBots(useApi<ManagersList>("/api/managers").data?.managers).get(agent.name);
  const now = liveLine(agent.name, live);
  const on = divisionIdsOf(agent.name, teams).map((id) => teams.find((d) => d.id === id)!);
  const t = SAY();
  return (
    <header className="sticky top-0 z-20 -mx-4 flex flex-col gap-3 bg-card/95 px-4 py-3 shadow-raised backdrop-blur sm:mx-0 sm:flex-row sm:items-center sm:rounded-xl sm:px-4">
      <div className="flex min-w-0 flex-1 items-center gap-3 sm:gap-4">
        <Face name={agent.name} icon={agent.icon} roles={roles} />
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <h1 aria-label={named ? `${p.nickname}, ${agent.name}` : agent.name} className="flex flex-wrap items-baseline gap-x-2 text-xl font-semibold break-words sm:text-2xl">
            {named && <><span>{p.nickname}</span><span aria-hidden className="text-muted-foreground">·</span></>}
            <span className={cn(named && "font-mono text-base font-normal text-muted-foreground sm:text-lg")}>{agent.name}</span>
          </h1>
          <p className="line-clamp-2 max-w-prose text-sm break-words text-muted-foreground">{named ? personaText(agent.name, p).tagline : purposeText(agent)}</p>
          <div className="flex flex-wrap items-center gap-1.5">
            {now && live ? <><StatusPill status={live.presence} /><span className="text-sm text-muted-foreground" title={live.task}>{now}</span></> : <AgentStatus row={agent} />}
            <ToneBadge tone={agent.hired_from ? "info" : "neutral"} icon={SOURCE_ICON[sourceKey(agent)]}>{sourceBadge(agent)}</ToneBadge>
            {agent.main_agent && <ToneBadge tone="info" icon={ROLE_ICON.main!}>{t.mainAgent}</ToneBadge>}
          </div>
          {on.length > 0 && (
            <ul aria-label={t.onTeams} className="flex flex-wrap items-center gap-1.5">
              <li className="text-xs text-muted-foreground">{t.onTeams}</li>
              {on.map((d) => { const Icon = iconOf(d); return <li key={d.id}><a href={hashHref(`/divisions/${encodeURIComponent(d.id)}`)} className={CHIP}><Icon aria-hidden className={cn("size-3 shrink-0", accentText(d))} />{d.name}</a></li>; })}
            </ul>
          )}
          {hired && <p className="text-xs break-words text-muted-foreground">{hired}</p>}
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2 max-sm:w-full sm:self-start">{actions}</div>}
    </header>
  );
}
