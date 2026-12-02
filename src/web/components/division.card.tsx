import type { DivisionView } from "../../server/divisions.types.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import type { Column } from "@/components/data.table.tsx";
import { DivisionMenu, type MenuItem } from "@/components/division.controls.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { cn } from "@/lib/cn.ts";
import { agentsText, colorOf, iconOf } from "@/lib/divisions.view.ts";
import { plural } from "@/lib/format.ts";

const FACES = 8;
const FOCUS = "outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

/** Link to a division's page. */
export const divisionHref = (id: string): string => `#/divisions/${encodeURIComponent(id)}`;

interface Props {
  division: DivisionView;
  limits: { warn: number; max: number };
  /** Managers running for this division; undefined while unknown (the managers list failed or is loading). */
  running?: number;
  /** Row actions ("⋯"); none = no menu. */
  menu?: MenuItem[];
}

/** One division as a card; the whole card links to its page (stretched link), the ⋯ menu sits above it. */
export function DivisionCard({ division: d, limits, running, menu = [] }: Props) {
  const Icon = iconOf(d);
  return (
    <article aria-label={d.name} className="relative flex h-full min-w-0 flex-col gap-3 rounded-lg border bg-card p-4 hover:bg-surface-hover">
      <div className="flex items-start gap-3">
        <span aria-hidden className={cn("flex size-11 shrink-0 items-center justify-center rounded-xl", colorOf(d))}><Icon className="size-5" /></span>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h3 className="flex flex-wrap items-center gap-x-2 gap-y-1 text-base font-semibold break-words">
            <a href={divisionHref(d.id)} className={cn("rounded-sm after:absolute after:inset-0 after:rounded-lg max-sm:inline-flex max-sm:min-h-11 max-sm:items-center", FOCUS)}>{d.name}</a>
            {d.implicit && <ToneBadge tone="info">Default</ToneBadge>}
          </h3>
          <p className="line-clamp-2 text-sm text-muted-foreground">{d.purpose || "No purpose written yet."}</p>
        </div>
        {menu.length > 0 && <div className="relative z-10 -mt-1 -mr-1"><DivisionMenu name={d.name} items={menu} /></div>}
      </div>
      {d.roster.length > 0 && (
        <div className="flex flex-wrap items-center gap-1" aria-hidden>
          {d.roster.slice(0, FACES).map((n) => <span key={n} title={n} className="rounded-full bg-muted p-0.5"><AgentAvatar role={n} size={24} decorative /></span>)}
          {d.roster.length > FACES && <span className="px-1 text-xs text-muted-foreground">+{d.roster.length - FACES}</span>}
        </div>
      )}
      <p className="mt-auto flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span>{agentsText(d.roster.length)}{d.roster.length > limits.warn && <span className="text-tone-warning-fg">, over {limits.warn} recommended</span>}</span>
        {!!running && <span>{plural(running, "manager")} running</span>}
        {d.projects.length > 0 && <span>Default for {plural(d.projects.length, "project")}</span>}
      </p>
    </article>
  );
}

/** One row of the list view. */
export interface DivisionRow { d: DivisionView; running: number | undefined; active: string | null; menu: MenuItem[] }

/** Columns of the Divisions list view; the name links to the page, the last column holds the ⋯ menu. */
export const divisionColumns: Column<DivisionRow>[] = [
  {
    id: "name", header: "Division", primary: true, width: "w-64",
    cell: ({ d }) => {
      const Icon = iconOf(d);
      return (
        <span className="flex min-w-0 items-center gap-2">
          <span aria-hidden className={cn("flex size-7 shrink-0 items-center justify-center rounded-lg", colorOf(d))}><Icon className="size-4" /></span>
          <span className="truncate font-medium">{d.name}</span>{d.implicit && <ToneBadge tone="info">Default</ToneBadge>}
        </span>
      );
    },
  },
  { id: "purpose", header: "Purpose", fill: true, hideBelow: "md", cell: ({ d }) => <span title={d.purpose} className="block truncate text-muted-foreground">{d.purpose || "—"}</span> },
  { id: "agents", header: "Agents", align: "right", width: "w-20", cell: ({ d }) => <span className="tabular-nums">{d.roster.length}</span> },
  { id: "running", header: "Running", align: "right", width: "w-20", hideBelow: "sm", cell: ({ running }) => <span className="tabular-nums">{running ?? "—"}</span> },
  { id: "projects", header: "Projects", align: "right", width: "w-20", hideBelow: "sm", cell: ({ d }) => <span className="tabular-nums">{d.projects.length}</span> },
  { id: "active", header: "Last active", width: "w-28", hideBelow: "lg", cell: ({ active }) => <RelativeTime iso={active} /> },
  { id: "menu", header: <span className="sr-only">Actions</span>, align: "right", width: "w-12", hideable: false, cell: ({ d, menu }) => <DivisionMenu name={d.name} items={menu} /> },
];
