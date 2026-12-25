import type { ReactNode } from "react";
import { TriangleAlert } from "lucide-react";
import type { ManagerRow } from "../../server/managers.types.ts";
import type { RowMenuItem } from "@/components/claude.row.menu.tsx";
import { PaginatedList } from "@/components/paginated.list.tsx";
import { ProjectCard, ProjectCardSkeleton } from "@/components/project.card.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { words } from "../../lang/lang.ts";
import { cardInsight, type InsightMap, type ProjectCardModel } from "@/lib/projects.view.ts";

const SAY = words(
  { retry: "Try again", loading: "Loading projects", list: "Projects", noun: "projects" },
  { retry: "Coba lagi", loading: "Memuat proyek", list: "Proyek", noun: "proyek" },
);
/** Cards shown while loading. */
const SKELETON_CARDS = 6;
/** Cards shown before Show more. */
const CARDS_PAGE = 24;

interface Props {
  cards: ProjectCardModel[] | undefined;
  now: number;
  totalCost: number;
  managers: Map<string, ManagerRow[]>;
  /** Undefined while /api/projects/insights loads: cards show placeholders for spark and faces. */
  insights: InsightMap | undefined;
  hrefOf: (project: string) => string;
  menuOf: (card: ProjectCardModel) => RowMenuItem[];
  stale?: boolean;
  error?: Error;
  onRetry: () => void;
  empty: ReactNode;
}

/** Grid layout of Projects: a responsive card grid (one column on phones) with loading, error and empty states. */
export function ProjectGrid({ cards, insights, now, totalCost, managers, hrefOf, menuOf, stale, error, onRetry, empty }: Props) {
  if (error) {
    return (
      <div role="alert" className="flex flex-col items-center gap-3 rounded-lg border border-dashed p-10 text-center text-sm">
        <TriangleAlert aria-hidden className="size-5 text-destructive" />
        <span>{error.message}</span>
        <Button size="sm" variant="outline" onClick={onRetry} className="max-sm:min-h-11">{SAY().retry}</Button>
      </div>
    );
  }
  const grid = "grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3";
  if (!cards) return <div role="status" aria-label={SAY().loading}className={grid}>{Array.from({ length: SKELETON_CARDS }, (_, i) => <ProjectCardSkeleton key={i} />)}</div>;
  if (!cards.length) return <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed p-10 text-center text-sm text-muted-foreground">{empty}</div>;
  return (
    <ul aria-label={SAY().list} aria-busy={stale || undefined} className={cn(grid, "transition-opacity", stale && "opacity-60")}>
      <PaginatedList items={cards} pageSize={CARDS_PAGE} noun={SAY().noun}inList render={(c) => (
        <li key={c.row.project} className="flex min-w-0 [&>article]:flex-1">
          <ProjectCard card={c} insight={cardInsight(c, insights)} now={now} totalCost={totalCost} managers={managers.get(c.row.project)} href={hrefOf(c.row.synthetic ? c.worktrees[0]!.project : c.row.project)} menu={menuOf(c)} />
        </li>
      )} />
    </ul>
  );
}
