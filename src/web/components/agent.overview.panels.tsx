import { CircleHelp, Network, Plus, X } from "lucide-react";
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
import { personaText } from "@/lib/persona.text.ts";
import { PERSONAS, personaOf } from "../../roles/roles.persona.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  {
    about: "About", character: (tone: string) => `Character: ${tone}`, whenPicked: "When managers pick it: ",
    divisions: "Divisions", add: "Add to division…", failed: (why: string) => `Couldn't load divisions. ${why}`, loading: "Loading divisions",
    none: "On no team yet. Add it to Default or a division to hire it.", of: (name: string) => `Divisions of ${name}`,
    removeFrom: (name: string, team: string) => `Remove ${name} from ${team}`, sections: "Agent sections",
  },
  {
    about: "Tentang", character: (tone) => `Watak: ${tone}`, whenPicked: "Kapan manager memilihnya: ",
    divisions: "Divisi", add: "Tambahkan ke divisi…", failed: (why) => `Divisi tidak bisa dimuat. ${why}`, loading: "Memuat divisi",
    none: "Belum ada di tim mana pun. Tambahkan ke Default atau sebuah divisi untuk merekrutnya.", of: (name) => `Divisi ${name}`,
    removeFrom: (name, team) => `Keluarkan ${name} dari ${team}`, sections: "Bagian halaman agent",
  },
);

/** The preset roles' `tone` (roles.persona.ts) in the interface's language. */
const TONES = words<Record<string, string>>(
  Object.fromEntries(Object.entries(PERSONAS).map(([role, p]) => [role, p.tone])),
  {
    manager: "tenang, tegas", architect: "praktis", researcher: "ingin tahu, ringkas", coder: "fokus, rapi, mengutamakan tes",
    reviewer: "teliti, adil", writer: "lugas", steward: "hati-hati", releaser: "teratur", tester: "cermat", debugger: "sabar", seo: "mengutamakan bukti", toolsmith: "praktis, teliti", critic: "menuntut, adil",
  },
);

/** Persona and description: who this bot is and when a manager picks it. */
export function AboutPanel({ agent }: { agent: AgentDetail }) {
  const p = personaOf(agent.name, agent.kind);
  const said = personaText(agent.name, p);
  const t = SAY();
  return (
    <Panel icon={CircleHelp} title={t.about}>
      {p.title && agent.kind === "preset" && <p className="text-sm"><span className="font-medium">{p.nickname}</span>, {said.title}. {said.tagline}</p>}
      {p.tone && <p className="text-sm text-muted-foreground">{t.character(TONES()[agent.name]!)}</p>}
      <p className="text-sm break-words"><span className="text-muted-foreground">{t.whenPicked}</span>{purposeText(agent)}</p>
    </Panel>
  );
}

interface DivisionsProps { agent: AgentDetail; divisions: readonly DivisionView[] | undefined; error?: Error; write: boolean; ops: AgentOps }

/** Divisions this agent is on (Default included), each a link with a remove button, plus "Add to division…". */
export function AgentDivisionsPanel({ agent, divisions, error, write, ops }: DivisionsProps) {
  if (!inPool(agent)) return null;
  const list = divisions ?? [];
  const mine = divisionIdsOf(agent.name, list).map((id) => list.find((d) => d.id === id)!);
  const t = SAY();
  return (
    <Panel icon={Network} title={t.divisions}count={divisions ? mine.length : undefined}
      action={write && <Button size="sm" variant="outline" onClick={() => ops.askDivisions([agent.name])}><Plus aria-hidden />{t.add}</Button>}>
      {error ? <p role="alert" className="text-sm text-tone-danger-fg">{t.failed(error.message)}</p>
        : !divisions ? <div role="status" aria-label={t.loading} className="h-8 w-2/3 rounded-md bg-muted motion-safe:animate-pulse" />
        : !mine.length ? <p className="text-sm text-muted-foreground">{t.none}</p>
        : <ul aria-label={t.of(agent.name)} className="flex flex-wrap gap-2">
            {mine.map((d) => (
              <li key={d.id} className="inline-flex h-8 items-center rounded-full bg-foreground/[0.04] text-sm max-sm:h-[2.875rem]">
                <a href={hashHref(`/divisions/${encodeURIComponent(d.id)}`)} className="flex h-full items-center rounded-l-full px-3 hover:bg-surface-hover">{d.name}</a>
                {write && <button type="button" aria-label={t.removeFrom(agent.name, d.name)} className="flex h-full items-center rounded-r-full px-2 text-muted-foreground hover:bg-surface-hover hover:text-foreground max-sm:min-w-11 max-sm:justify-center"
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
    <nav aria-label={SAY().sections} className="-mx-4 flex overflow-x-auto border-b px-4 sm:mx-0 sm:px-0">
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
