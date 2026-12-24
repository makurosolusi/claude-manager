import { ChevronLeft, Users } from "lucide-react";
import type { DivisionView } from "../../server/divisions.types.ts";
import type { ManagersList } from "../../server/managers.types.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { BotIdentity } from "@/components/bot.identity.tsx";
import { EmptyState } from "@/components/empty.state.tsx";
import { managerFace, projectOf } from "@/components/managers.persona.ts";
import { TeamChip } from "@/components/managers.unified.cells.tsx";
import { Panel } from "@/components/panel.tsx";
import { actOfStatus, StatusPill } from "@/components/status.pill.tsx";
import { buttonVariants } from "@/components/ui/button.tsx";
import { useApi } from "@/lib/api.client.ts";
import { botName, personaFor, presenceOf } from "@/lib/bot.persona.ts";
import { cn } from "@/lib/cn.ts";
import { callNameOf } from "@/lib/manager.callname.ts";
import { PRIVACY_HIDDEN } from "@/lib/privacy.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { managerStatus } from "@/lib/managers.status.ts";
import { useNow } from "@/lib/now.ts";

interface Props {
  /** The division whose manager this page is about (its `agent` is `<id>-manager`). */
  team: DivisionView;
  teams: readonly DivisionView[];
  /** Refresh tick. */
  tick: number;
}

/**
 * Read-only profile of a division's manager (`#/agents/<division>-manager`): it is no pool agent, so this page shows who it is,
 * what it is for, who it can hand work to and where it runs now; its rules and roster are edited on the division page.
 */
export function ManagerProfile({ team, teams, tick }: Props) {
  const f = managerFace(team.agent, null, teams);
  const persona = personaFor(f.role, "preset");
  const running = useApi<ManagersList>("/api/managers", {}, tick).data?.managers.filter((m) => m.agent === team.agent) ?? [];
  const now = useNow();
  const division = hashHref(`/divisions/${encodeURIComponent(team.id)}`);
  return (
    <div className="flex flex-col gap-4">
      <a href={hashHref("/agents")} className="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground max-sm:min-h-11"><ChevronLeft aria-hidden className="size-4" />Agents</a>
      <section aria-labelledby="mp-name" className="flex flex-wrap items-center gap-4 rounded-xl border bg-card p-4 sm:p-6">
        <AgentAvatar role={f.role} icon={f.icon} manager size={96} decorative className="max-sm:size-16" />
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <h1 id="mp-name" className="text-2xl font-semibold tracking-[-0.01em]">{f.nickname}</h1>
          <p className="text-sm text-muted-foreground">{f.line}{persona.title !== "Custom agent" ? ` · ${persona.title}` : ""}</p>
          {team.purpose && <p className="max-w-prose text-sm">{team.purpose}</p>}
          <span className="flex flex-wrap items-center gap-2"><TeamChip name={team.name} team={team} /><span className="text-xs text-muted-foreground">Read-only: its rules and team live on the division page.</span></span>
        </div>
        <a href={division} className={cn(buttonVariants(), "max-sm:w-full max-sm:min-h-11")}>Open {team.name}</a>
      </section>
      <div className="grid items-start gap-4 lg:grid-cols-2 [&>*]:min-w-0">
        <Panel title={`Who ${f.nickname} can hand work to`} count={team.roster.length}>
          {team.roster.length === 0
            ? <EmptyState icon={Users} title="No one on the team yet" line="Add agents on the division page." size="compact" action={{ label: `Open ${team.name}`, href: division }} />
            : <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3">{team.roster.map((r) => <li key={r}><BotIdentity name={r} line={botName(r) === r ? undefined : r} href={hashHref(`/agents/${encodeURIComponent(r)}`)} /></li>)}</ul>}
        </Panel>
        <Panel title="Running now" count={running.length}>
          {running.length === 0
            ? <EmptyState bot={f.role} title={`${f.nickname} is not running`} line={`Start a manager in ${team.name} to give it work.`} size="compact" />
            : <ul className="flex flex-col divide-y">
                {running.map((m) => {
                  const s = managerStatus(m, now, m.workers ?? 0);
                  return (
                    <li key={m.id} className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0">
                      <BotIdentity name={f.role} manager size="md" label={callNameOf(m, f.nickname)} line={m.name ?? projectOf(m.cwd) ?? PRIVACY_HIDDEN} presence={presenceOf(s.key)} act={actOfStatus(s)} href={hashHref(`/managers/${encodeURIComponent(m.id)}`)} />
                      <StatusPill status={s} mark={false} />
                    </li>
                  );
                })}
              </ul>}
        </Panel>
        {persona.goodFor[0] && (
          <Panel title="Good for">
            <ul className="flex list-disc flex-col gap-1 pl-5 text-sm">{persona.goodFor.map((g) => <li key={g}>{g}</li>)}</ul>
          </Panel>
        )}
        {team.rules && <Panel title="Division rules"><p className="text-sm whitespace-pre-wrap">{team.rules}</p></Panel>}
      </div>
    </div>
  );
}
