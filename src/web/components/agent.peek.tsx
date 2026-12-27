import { Network, ThumbsUp } from "lucide-react";
import type { AgentRow } from "../../server/agents.types.ts";
import { agentFacts, FactList, presenceLabel } from "@/components/agent.card.tsx";
import { personaText } from "@/lib/persona.text.ts";
import { words } from "../../lang/lang.ts";
import { BotIdentity } from "@/components/bot.identity.tsx";
import { SidePanel } from "@/components/side.panel.tsx";
import { StatusPill } from "@/components/status.pill.tsx";
import { buttonVariants } from "@/components/ui/button.tsx";
import { liveLine, type LiveBot } from "@/lib/agents.live.ts";
import { purposeText } from "@/lib/agents.owner.ts";
import { CHIP_FILL } from "@/lib/chip.style.ts";
import { cn } from "@/lib/cn.ts";
import { personaFor } from "@/lib/bot.persona.ts";
import { hashHref } from "@/lib/hash.route.ts";

const SAY = words(
  { goodFor: "Good for", teams: "Teams", onTeams: "On teams", profile: "Open profile" },
  { goodFor: "Cocok untuk", teams: "Tim", onTeams: "Ada di tim", profile: "Buka profil" },
);

/** Props of an agent's peek panel. */
export interface AgentPeekProps {
  open: boolean;
  onClose: () => void;
  row: AgentRow;
  write: boolean;
  /** What it is doing now; absent = not live. */
  live?: LiveBot;
  /** Teams it is on, as chips. */
  divisions: readonly { id: string; name: string }[];
  /** Routing note, when routing changes its model. */
  routed?: string | null;
  /** Link to the full agent page. */
  href: string;
}

const CHIP = cn("inline-flex min-h-7 items-center rounded-full px-2.5 text-xs outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring max-sm:min-h-11", CHIP_FILL);

/** Quick look at one agent without leaving the list: who it is, what it is doing, its teams and the plain facts (model, edit, cost). */
export function AgentPeek({ open, onClose, row, write, live, divisions, routed, href }: AgentPeekProps) {
  const persona = personaFor(row.name, row.kind);
  const p = { ...persona, ...personaText(row.name, persona) };
  const line = liveLine(row.name, live);
  const t = SAY();
  return (
    <SidePanel open={open} title={p.nickname} description={row.kind === "preset" ? p.title : row.name} onClose={onClose}>
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 py-4 sm:px-6">
        <BotIdentity name={row.name} icon={row.icon} from={row.kind} size="lg" presence={live?.presence} line={row.kind === "preset" ? p.tagline : purposeText(row)} />
        {line && live && <p className="flex flex-wrap items-center gap-2 text-sm"><StatusPill status={live.presence} pending={presenceLabel(live.presence)} mark={live.presence === "offline"} />{line}{live.task && <span className="w-full text-muted-foreground">“{live.task}”</span>}</p>}
        {p.goodFor.length > 0 && row.kind === "preset" && (
          <section aria-label={t.goodFor} className="flex flex-col gap-1.5 text-sm">
            <h3 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><ThumbsUp aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />{t.goodFor}</h3>
            <ul className="list-inside list-disc">{p.goodFor.map((g) => <li key={g}>{g}</li>)}</ul>
          </section>
        )}
        {divisions.length > 0 && (
          <section aria-label={t.teams} className="flex flex-col gap-1.5">
            <h3 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><Network aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />{t.onTeams}</h3>
            <ul className="flex flex-wrap gap-1.5">{divisions.map((d) => <li key={d.id}><a className={CHIP} href={hashHref(`/divisions/${encodeURIComponent(d.id)}`)}>{d.name}</a></li>)}</ul>
          </section>
        )}
        <FactList facts={agentFacts(row, write)} />
        {routed && <p className="text-xs text-muted-foreground">{routed}</p>}
      </div>
      <footer className="flex shrink-0 justify-end gap-2 border-t px-4 py-3 sm:px-6">
        <a href={href} className={buttonVariants()}>{t.profile}</a>
      </footer>
    </SidePanel>
  );
}
