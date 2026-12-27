import { FolderGit2, Users } from "lucide-react";
import type { DivisionView } from "../../server/divisions.types.ts";
import { BotIdentity } from "@/components/bot.identity.tsx";
import { leadHref, leadLine } from "@/components/division.card.tsx";
import { SidePanel } from "@/components/side.panel.tsx";
import { StatusPill } from "@/components/status.pill.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import type { LiveBot } from "@/lib/agents.live.ts";
import { botName } from "@/lib/bot.persona.ts";
import { agentHref } from "@/lib/divisions.team.ts";
import { agentsText } from "@/lib/divisions.view.ts";
import { DIV_SAY } from "@/lib/divisions.words.ts";
import { purposeText } from "@/lib/divisions.purpose.ts";
import { fmtProject } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";

/** Props of a division's peek panel. */
export interface DivisionPeekProps {
  /** The division to show; null = closed. */
  division: DivisionView | null;
  onClose: () => void;
  /** Live bots by agent name. */
  live?: ReadonlyMap<string, LiveBot>;
  /** Starts this division's manager; none = no button. */
  onStart?: (d: DivisionView) => void;
}

/** Quick look at a division from the list: its manager (live), every member with what they are doing, and its projects. */
export function DivisionPeek({ division: d, onClose, live, onStart }: DivisionPeekProps) {
  const say = DIV_SAY();
  return (
    <SidePanel open={!!d} title={d?.name ?? say.division} description={d ? purposeText(d) || agentsText(d.roster.length) : undefined} onClose={onClose}>
      {d && (
        <>
          <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 py-4 sm:px-6">
            <section aria-label="Manager" className="flex flex-col gap-2 rounded-lg bg-foreground/[0.04] p-3">
              <BotIdentity name="manager" manager size="lg" presence={live?.get(d.agent)?.presence ?? "offline"} line={leadLine(d, live)} href={leadHref(d)} />
            </section>
            <section aria-labelledby="peek-team" className="flex flex-col gap-2">
              <h3 id="peek-team" className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><Users aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />{say.team} · {agentsText(d.roster.length)}</h3>
              {d.roster.length === 0 ? <p className="text-sm text-muted-foreground">{say.nobody}</p> : (
                <ul className="flex flex-col gap-1">
                  {d.roster.map((name) => {
                    const p = live?.get(name)?.presence;
                    return (
                      <li key={name} className="flex min-h-12 items-center justify-between gap-3 py-1.5">
                        <BotIdentity name={name} presence={p} line={botName(name) !== name ? name : undefined} href={agentHref(name)} />
                        {p && p !== "offline" && <StatusPill status={p} variant="dot" mark={false} className="text-xs" />}
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
            {d.projects.length > 0 && (
              <section aria-label={say.projects} className="flex flex-col gap-1.5 text-sm">
                <h3 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><FolderGit2 aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />{say.defaultFor(d.projects.length)}</h3>
                <ul className="flex flex-col gap-1">{d.projects.map((p) => <li key={p} title={p} className="truncate">{fmtProject(p)}</li>)}</ul>
              </section>
            )}
          </div>
          <footer className="flex shrink-0 flex-wrap justify-end gap-2 border-t px-4 py-3 sm:px-6">
            {onStart && <Button variant="outline" onClick={() => onStart(d)}>{say.startManager}</Button>}
            <a href={hashHref(`/divisions/${encodeURIComponent(d.id)}`)} className={buttonVariants()}>{say.openDivision}</a>
          </footer>
        </>
      )}
    </SidePanel>
  );
}
