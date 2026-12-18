import type { DivisionView } from "../../server/divisions.types.ts";
import { FaceStack } from "@/components/face.stack.tsx";
import { managerRole } from "@/components/managers.persona.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import { botIcon } from "@/lib/bot.persona.ts";
import { callNameOf } from "@/lib/manager.callname.ts";
import { cn } from "@/lib/cn.ts";
import { colorOf, iconOf } from "@/lib/divisions.view.ts";
import { hashHref } from "@/lib/hash.route.ts";

/** One team on Home: how many of its managers run, and which of its bots work right now. */
export interface TeamLive { running: number; working: ReadonlySet<string>; /** Call names of its running managers that have one. */ calls?: readonly string[] }

/** "Your teams": every division as a tile with its colour and icon, its manager's face, its roster as faces (working ones pulse) and a link in. */
export function HomeTeams({ teams, live }: { teams: readonly DivisionView[]; live: Record<string, TeamLive> }) {
  if (teams.length === 0) return null;
  return (
    <section aria-labelledby="home-teams" className="flex flex-col gap-2">
      <h2 id="home-teams" className="text-sm font-semibold">Your teams</h2>
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {teams.map((d) => {
          const Icon = iconOf(d);
          const l = live[d.id] ?? { running: 0, working: new Set<string>() };
          const name = d.implicit ? "Default" : d.name;
          // The call name of a running manager ("parrot"), as the cards and sidebar say it; never the role's persona.
          const lead = callNameOf({ callName: l.calls?.[0], agent: d.agent }, d.implicit ? "Manager" : `${name} manager`);
          return (
            <li key={d.id}>
              <div className="group relative flex h-full min-w-0 flex-col gap-3 rounded-xl border bg-card p-3 text-card-foreground hover:bg-surface-hover/40 has-[a:focus-visible]:outline-2 has-[a:focus-visible]:outline-solid has-[a:focus-visible]:outline-ring">
                <span className="flex min-w-0 items-center gap-2">
                  <span aria-hidden className={cn("flex size-8 shrink-0 items-center justify-center rounded-lg border", colorOf(d))}><Icon className="size-4" /></span>
                  <span className="flex min-w-0 flex-col leading-tight">
                    <a href={hashHref(`/divisions/${encodeURIComponent(d.id)}`)} className="truncate text-sm font-medium outline-hidden group-hover:underline after:absolute after:inset-0 after:rounded-xl after:content-['']">{name}</a>
                    <span className="truncate text-xs text-muted-foreground">{l.running > 0 ? `${lead} is running${l.running > 1 ? ` ×${l.running}` : ""}` : "Not running"}</span>
                  </span>
                </span>
                <span className="relative z-10 flex w-fit items-center gap-2">
                  <AgentAvatar role={managerRole(d.agent, teams)} icon={botIcon(d.agent)} manager size={28} decorative className={cn("rounded-full", l.running > 0 ? "ring-2 ring-tone-success" : "opacity-70")} />
                  <span aria-hidden className="h-4 w-px bg-border" />
                  <FaceStack bots={d.roster.map((r) => ({ name: r, presence: l.working.has(r) ? "working" as const : "idle" as const }))} label={`${name} team`} size={24} max={5} live={l.working.size > 0} />
                </span>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
