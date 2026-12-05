import { PanelRightOpen } from "lucide-react";
import type { DivisionView } from "../../server/divisions.types.ts";
import { BotIdentity } from "@/components/bot.identity.tsx";
import type { Column } from "@/components/data.table.tsx";
import { DivisionMenu, type MenuItem } from "@/components/division.controls.tsx";
import { FaceStack } from "@/components/face.stack.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import type { LiveBot } from "@/lib/agents.live.ts";
import { cn } from "@/lib/cn.ts";
import { accentEdge, accentTile } from "@/lib/division.accent.ts";
import { agentsText, iconOf } from "@/lib/divisions.view.ts";
import { plural } from "@/lib/format.ts";
import { hashHref } from "@/lib/hash.route.ts";

/** Faces on a card before "+N". */
const FACES = 6;
const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

/** Link to a division's page. */
export const divisionHref = (id: string): string => `#/divisions/${encodeURIComponent(id)}`;

/** Link to a division manager's profile (`#/agents/manager`, `#/agents/<id>-manager`). */
export const leadHref = (d: Pick<DivisionView, "agent">): string => hashHref(`/agents/${encodeURIComponent(d.agent)}`);

/** "Frontend manager · idle on proj/shop-web", "· not running", or just the role while live state is unknown. */
export function leadLine(d: Pick<DivisionView, "name" | "implicit" | "agent">, live?: ReadonlyMap<string, LiveBot>): string {
  const lead = live?.get(d.agent);
  const role = d.implicit ? "Manager" : `${d.name} manager`;
  if (!live) return role;
  if (!lead || lead.presence === "offline") return `${role} · not running`;
  return `${role} · ${lead.presence === "working" ? "working" : lead.presence === "waiting" ? "needs you" : "idle"} on ${lead.project}`;
}

/** The roster as faces, ringed by what each one is doing now. */
export const rosterBots = (d: Pick<DivisionView, "roster">, live?: ReadonlyMap<string, LiveBot>) => d.roster.map((name) => ({ name, presence: live?.get(name)?.presence }));

interface Props {
  division: DivisionView;
  limits: { warn: number; max: number };
  /** Managers running for this division; undefined while unknown (the managers list failed or is loading). */
  running?: number;
  /** Row actions ("⋯"); none = no menu. */
  menu?: MenuItem[];
  /** Live bots by agent name: the lead's ring and status line, and the roster's rings. */
  live?: ReadonlyMap<string, LiveBot>;
  /** When its manager last did something. */
  active?: string | null;
  /** Opens the peek panel; none = no peek button. */
  onPeek?: () => void;
}

/**
 * One division as a squad card: its colour and icon, the manager in front (face, presence, where it runs, link to its profile), the
 * team's faces behind, then size, activity and projects. The name's link covers the card; the lead, faces, peek and ⋯ sit above it.
 */
export function DivisionCard({ division: d, limits, running, menu = [], live, active, onPeek }: Props) {
  const Icon = iconOf(d);
  const bots = rosterBots(d, live);
  return (
    <article aria-label={d.name} className={cn("relative flex h-full min-w-0 flex-col gap-3 rounded-xl border border-l-4 bg-card p-4 transition-colors hover:bg-surface-hover", accentEdge(d))}>
      <div className="flex items-start gap-3">
        <span aria-hidden className={cn("flex size-11 shrink-0 items-center justify-center rounded-xl", accentTile(d))}><Icon className="size-5" /></span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h3 className="flex flex-wrap items-center gap-x-2 gap-y-1 text-base font-semibold break-words">
            <a href={divisionHref(d.id)} className={cn("rounded-sm after:absolute after:inset-0 after:rounded-xl max-sm:inline-flex max-sm:min-h-11 max-sm:items-center", FOCUS)}>{d.name}</a>
            {d.implicit && <ToneBadge tone="info">Default</ToneBadge>}
          </h3>
          <p className="line-clamp-2 text-sm text-muted-foreground">{d.purpose || "No purpose written yet."}</p>
        </div>
        {menu.length > 0 && <div className="relative z-10 -mt-1 -mr-1"><DivisionMenu name={d.name} items={menu} /></div>}
      </div>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-lg bg-muted/40 p-2">
        <BotIdentity name="manager" manager presence={live?.get(d.agent)?.presence ?? (live ? "offline" : undefined)} line={leadLine(d, live)} href={leadHref(d)} className="relative z-10" />
        <FaceStack bots={bots} label={`${d.name} team`} max={FACES} size={28} live={bots.some((b) => b.presence === "working")} className="relative z-10" />
      </div>
      <p className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span>{agentsText(d.roster.length)}{d.roster.length > limits.warn && <span className="text-tone-warning-fg">, over {limits.warn} recommended</span>}</span>
        {!!running && <span>{plural(running, "manager")} running</span>}
        {d.projects.length > 0 && <span>Default for {plural(d.projects.length, "project")}</span>}
        {active && <span>Active <RelativeTime iso={active} /></span>}
        {onPeek && (
          <button type="button" onClick={onPeek} aria-label={`Peek at ${d.name}`} title="Peek"
            className={cn("relative z-10 ml-auto inline-flex size-8 items-center justify-center rounded-md hover:bg-background hover:text-foreground max-sm:size-11", FOCUS)}>
            <PanelRightOpen aria-hidden className="size-4" />
          </button>
        )}
      </p>
    </article>
  );
}

/** One row of the list view. */
export interface DivisionRow { d: DivisionView; running: number | undefined; active: string | null; menu: MenuItem[]; live?: ReadonlyMap<string, LiveBot> }

/** Columns of the Divisions list view; the name links to the page, the last column holds the ⋯ menu. */
export const divisionColumns: Column<DivisionRow>[] = [
  {
    id: "name", header: "Division", primary: true, width: "w-64",
    cell: ({ d }) => {
      const Icon = iconOf(d);
      return (
        <span className="flex min-w-0 items-center gap-2">
          <span aria-hidden className={cn("flex size-7 shrink-0 items-center justify-center rounded-lg", accentTile(d))}><Icon className="size-4" /></span>
          <span className="truncate font-medium">{d.name}</span>{d.implicit && <ToneBadge tone="info">Default</ToneBadge>}
        </span>
      );
    },
  },
  { id: "purpose", header: "Purpose", fill: true, hideBelow: "md", cell: ({ d }) => <span title={d.purpose} className="block truncate text-muted-foreground">{d.purpose || "—"}</span> },
  { id: "team", header: "Team", width: "w-40", hideBelow: "sm", cell: ({ d, live }) => <FaceStack bots={rosterBots(d, live)} label={`${d.name} team`} max={4} size={22} /> },
  { id: "agents", header: "Agents", align: "right", width: "w-20", cell: ({ d }) => <span className="tabular-nums">{d.roster.length}</span> },
  { id: "running", header: "Running", align: "right", width: "w-20", hideBelow: "sm", cell: ({ running }) => <span className="tabular-nums">{running ?? "—"}</span> },
  { id: "projects", header: "Projects", align: "right", width: "w-20", hideBelow: "sm", cell: ({ d }) => <span className="tabular-nums">{d.projects.length}</span> },
  { id: "active", header: "Last active", width: "w-28", hideBelow: "lg", cell: ({ active }) => <RelativeTime iso={active} /> },
  { id: "menu", header: <span className="sr-only">Actions</span>, align: "right", width: "w-12", hideable: false, cell: ({ d, menu }) => <DivisionMenu name={d.name} items={menu} /> },
];
