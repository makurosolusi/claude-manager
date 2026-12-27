import { PanelRightOpen, Plus, Star } from "lucide-react";
import type { DivisionView } from "../../server/divisions.types.ts";
import { BotIdentity } from "@/components/bot.identity.tsx";
import type { Column } from "@/components/data.table.tsx";
import { DivisionMenu, type MenuItem } from "@/components/division.controls.tsx";
import { FaceStack } from "@/components/face.stack.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import type { LiveBot } from "@/lib/agents.live.ts";
import { cn } from "@/lib/cn.ts";
import { accentTile } from "@/lib/division.accent.ts";
import { agentsText, iconOf } from "@/lib/divisions.view.ts";
import { DIV_SAY } from "@/lib/divisions.words.ts";
import { purposeText } from "@/lib/divisions.purpose.ts";
import { hashHref } from "@/lib/hash.route.ts";

/** Faces on a card before "+N". */
const FACES = 6;
const FOCUS = "focus-ring-inset";

/** Link to a division's page. */
export const divisionHref = (id: string): string => `#/divisions/${encodeURIComponent(id)}`;

/** Link to a division manager's profile (`#/agents/manager`, `#/agents/<id>-manager`). */
export const leadHref = (d: Pick<DivisionView, "agent">): string => hashHref(`/agents/${encodeURIComponent(d.agent)}`);

/** "Frontend manager · idle on proj/shop-web", "· not running", or just the role while live state is unknown. */
export function leadLine(d: Pick<DivisionView, "name" | "implicit" | "agent">, live?: ReadonlyMap<string, LiveBot>): string {
  const lead = live?.get(d.agent);
  const t = DIV_SAY();
  const role = d.implicit ? "Manager" : t.managerOf(d.name);
  if (!live) return role;
  if (!lead || lead.presence === "offline") return `${role} · ${t.notRunning}`;
  return t.on(role, t.presence[lead.presence === "working" || lead.presence === "waiting" ? lead.presence : "idle"], lead.project);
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
  const t = DIV_SAY();
  return (
    <article aria-label={d.name} className={cn("relative flex h-full min-w-0 flex-col gap-3 rounded-xl bg-card p-4 transition-colors hover:bg-surface-hover")}>
      <div className="flex items-start gap-3">
        <span aria-hidden className={cn("flex size-11 shrink-0 items-center justify-center rounded-xl", accentTile(d))}><Icon className="size-5" /></span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h3 className="flex flex-wrap items-center gap-x-2 gap-y-1 text-base font-semibold break-words">
            <a href={divisionHref(d.id)} className={cn("rounded-sm after:absolute after:inset-0 after:rounded-xl max-sm:inline-flex max-sm:min-h-11 max-sm:items-center", FOCUS)}>{d.name}</a>
            {d.implicit && <ToneBadge tone="info" icon={Star}>Default</ToneBadge>}
          </h3>
          <p className="line-clamp-2 text-sm text-muted-foreground">{purposeText(d) || t.noPurpose}</p>
        </div>
        {menu.length > 0 && <div className="relative z-10 -mt-1 -mr-1"><DivisionMenu name={d.name} items={menu} /></div>}
      </div>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-lg bg-muted/40 p-2">
        <BotIdentity name="manager" manager presence={live?.get(d.agent)?.presence ?? (live ? "offline" : undefined)} line={leadLine(d, live)} href={leadHref(d)} className="relative z-10" />
        <FaceStack bots={bots} label={t.teamOf(d.name)} max={FACES} size={28} className="relative z-10" />
      </div>
      <p className="mt-auto flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span>{agentsText(d.roster.length)}{d.roster.length > limits.warn && <span className="text-tone-warning-fg">{t.overRecommended(limits.warn)}</span>}</span>
        {!!running && <span>{t.managersRunning(running)}</span>}
        {d.projects.length > 0 && <span>{t.defaultFor(d.projects.length)}</span>}
        {active && <span>{t.active} <RelativeTime iso={active} /></span>}
        {onPeek && (
          <button type="button" onClick={onPeek} aria-label={t.peekAt(d.name)} title={t.peek}
            className={cn("relative z-10 ml-auto inline-flex size-8 items-center justify-center rounded-md hover:bg-background hover:text-foreground max-sm:size-11", FOCUS)}>
            <PanelRightOpen aria-hidden className="size-4" />
          </button>
        )}
      </p>
    </article>
  );
}

/** The card beside the only team: says why to split it and opens the New division dialog. */
export function NewDivisionCard({ onClick }: { onClick: () => void }) {
  const t = DIV_SAY();
  return (
    <button type="button" onClick={onClick}
      className={cn("flex h-full min-h-40 w-full flex-col items-center justify-center gap-2 rounded-xl border border-dashed p-4 text-center hover:bg-surface-hover", FOCUS)}>
      <Plus aria-hidden className="size-5 text-muted-foreground" />
      <span className="text-base font-semibold">{t.newDivision}</span>
      <span className="text-sm text-muted-foreground">{t.why}</span>
    </button>
  );
}

/** One row of the list view. */
export interface DivisionRow { d: DivisionView; running: number | undefined; active: string | null; menu: MenuItem[]; live?: ReadonlyMap<string, LiveBot> }

/** Columns of the Divisions list view; the name links to the page, the last column holds the ⋯ menu. */
export const divisionColumns = (t = DIV_SAY()): Column<DivisionRow>[] => [
  {
    id: "name", header: "Division", primary: true, width: "w-64",
    cell: ({ d }) => {
      const Icon = iconOf(d);
      return (
        <span className="flex min-w-0 items-center gap-2">
          <span aria-hidden className={cn("flex size-7 shrink-0 items-center justify-center rounded-lg", accentTile(d))}><Icon className="size-4" /></span>
          <span className="truncate font-medium">{d.name}</span>{d.implicit && <ToneBadge tone="info" icon={Star}>Default</ToneBadge>}
        </span>
      );
    },
  },
  { id: "purpose", header: t.purpose, fill: true, hideBelow: "md", cell: ({ d }) => <span title={purposeText(d)} className="block truncate text-muted-foreground">{purposeText(d) || "—"}</span> },
  { id: "team", header: t.team, width: "w-40", hideBelow: "sm", cell: ({ d, live }) => <FaceStack bots={rosterBots(d, live)} label={t.teamOf(d.name)} max={4} size={22} /> },
  { id: "agents", header: "Agents", align: "right", width: "w-20", cell: ({ d }) => <span className="tabular-nums">{d.roster.length}</span> },
  { id: "running", header: t.running, align: "right", width: "w-20", hideBelow: "sm", cell: ({ running }) => <span className="tabular-nums">{running ?? "—"}</span> },
  { id: "projects", header: t.projects, align: "right", width: "w-20", hideBelow: "sm", cell: ({ d }) => <span className="tabular-nums">{d.projects.length}</span> },
  { id: "active", header: t.lastActive, width: "w-28", hideBelow: "lg", cell: ({ active }) => <RelativeTime iso={active} /> },
  { id: "menu", header: <span className="sr-only">{t.actions}</span>,align: "right", width: "w-12", hideable: false, cell: ({ d, menu }) => <DivisionMenu name={d.name} items={menu} /> },
];
