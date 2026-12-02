import { Plus, X } from "lucide-react";
import type { AgentDetail } from "../../server/agents.types.ts";
import type { DivisionView } from "../../server/divisions.types.ts";
import { inPool } from "@/components/agent.menu.tsx";
import type { AgentOps } from "@/components/agent.ops.tsx";
import { Panel } from "@/components/panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { divisionIdsOf, DETAIL_TABS, type DetailTab } from "@/lib/agents.facets.ts";
import { purposeText } from "@/lib/agents.owner.ts";
import { cn } from "@/lib/cn.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { personaOf } from "../../roles/roles.persona.ts";

/** Persona and description: who this bot is and when a manager picks it. */
export function AboutPanel({ agent }: { agent: AgentDetail }) {
  const p = personaOf(agent.name, agent.kind);
  return (
    <Panel title="About">
      {p.title && agent.kind === "preset" && <p className="text-sm"><span className="font-medium">{p.nickname}</span>, {p.title}. {p.tagline}</p>}
      {p.tone && <p className="text-sm text-muted-foreground">Character: {p.tone}</p>}
      <p className="text-sm break-words"><span className="text-muted-foreground">When managers pick it: </span>{purposeText(agent)}</p>
    </Panel>
  );
}

interface DivisionsProps { agent: AgentDetail; divisions: readonly DivisionView[] | undefined; error?: Error; write: boolean; ops: AgentOps }

/** Divisions this agent is on, each a link with a remove button, plus "Add to division…". Default (every enabled agent) is named, not listed. */
export function AgentDivisionsPanel({ agent, divisions, error, write, ops }: DivisionsProps) {
  if (!inPool(agent)) return null;
  const list = divisions?.filter((d) => !d.implicit) ?? [];
  const mine = divisionIdsOf(agent.name, list).map((id) => list.find((d) => d.id === id)!);
  return (
    <Panel title="Divisions" count={divisions ? mine.length : undefined}
      action={write && <Button size="sm" variant="outline" onClick={() => ops.askDivisions([agent.name])}><Plus aria-hidden />Add to division…</Button>}>
      {error ? <p role="alert" className="text-sm text-tone-danger-fg">Couldn't load divisions. {error.message}</p>
        : !divisions ? <div role="status" aria-label="Loading divisions" className="h-8 w-2/3 rounded-md bg-muted motion-safe:animate-pulse" />
        : !mine.length ? <p className="text-sm text-muted-foreground">{agent.status === "enabled" ? "Only in Default, which holds every enabled agent." : "In no division."}</p>
        : <ul aria-label={`Divisions of ${agent.name}`} className="flex flex-wrap gap-2">
            {mine.map((d) => (
              <li key={d.id} className="inline-flex h-8 items-center rounded-full border text-sm max-sm:h-[2.875rem]">
                <a href={hashHref(`/divisions/${encodeURIComponent(d.id)}`)} className="flex h-full items-center rounded-l-full px-3 hover:bg-surface-hover">{d.name}</a>
                {write && <button type="button" aria-label={`Remove ${agent.name} from ${d.name}`} className="flex h-full items-center rounded-r-full px-2 text-muted-foreground hover:bg-surface-hover hover:text-foreground max-sm:min-w-11 max-sm:justify-center"
                  onClick={() => ops.applyRoster([{ id: d.id, assign: [], unassign: [agent.name] }], list)}><X aria-hidden className="size-3.5" /></button>}
              </li>
            ))}
          </ul>}
    </Panel>
  );
}

/** Tab links of the agent page; the open tab is in `?tab=` so it survives reloads and can be shared. */
export function AgentDetailTabs({ name, tab, hide }: { name: string; tab: DetailTab; hide: readonly DetailTab[] }) {
  const path = `/agents/${encodeURIComponent(name)}`;
  return (
    <nav aria-label="Agent sections" className="-mx-4 flex overflow-x-auto border-b px-4 sm:mx-0 sm:px-0">
      {DETAIL_TABS.filter((t) => !hide.includes(t.id)).map((t) => (
        <a key={t.id} href={hashHref(path, t.id === "overview" ? {} : { tab: t.id })} aria-current={t.id === tab ? "page" : undefined}
          className={cn(
            "flex min-h-11 shrink-0 items-center border-b-2 px-3 text-sm whitespace-nowrap outline-hidden focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring",
            t.id === tab ? "border-foreground font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
            t.id === "danger" && t.id !== tab && "text-tone-danger-fg/80",
          )}>
          {t.label}
        </a>
      ))}
    </nav>
  );
}
