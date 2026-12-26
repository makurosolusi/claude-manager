import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/cn.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { rangeParam, type Range } from "@/lib/range.ts";
import { type Crumb, crumbs } from "@/lib/shell.routes.ts";
import { divisionIdOf, useDivisionName } from "@/lib/use.division.name.ts";
import { useManagerName } from "@/lib/use.manager.name.ts";

/** The manager a path is about; null for every other page. */
export const managerIdOf = (path: string): string | null => /^\/managers\/([0-9a-f-]{36})$/.exec(path)?.[1] ?? null;
/** The trail with `name` in place of its last crumb's label; unchanged without one. */
export const withName = (items: Crumb[], name: string | null): Crumb[] => (name ? [...items.slice(0, -1), { ...items.at(-1)!, label: name }] : items);

/** Breadcrumb for the current route: parent crumbs link (keeping the range), the last one is the page. Parents hide on phones, the leaf truncates, and on a phone with too little room to read it, is not drawn (the page's title is right below). `version` refetches a division's name after a rename. */
export function Breadcrumb({ path, range, version }: { path: string; range: Range; version?: number }) {
  const managerId = managerIdOf(path);
  const managerName = useManagerName(managerId);
  const divisionName = useDivisionName(divisionIdOf(path), version);
  const items = withName(crumbs(path), managerId ? managerName : divisionName);
  return (
    <nav aria-label="Breadcrumb" className="@container min-w-0 flex-1">
      <ol className="flex min-w-0 items-center gap-1.5 text-[13px]">
        {items.map((c, i) => {
          const last = i === items.length - 1;
          return (
            <li key={c.path ?? c.label} className={cn("flex min-w-0 items-center gap-1.5", !last && "max-sm:hidden")}>
              {c.path && !last ? (
                <a href={hashHref(c.path, { range: rangeParam(range) })} className="rounded-sm text-muted-foreground outline-hidden hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">{c.label}</a>
              ) : (
                <span aria-current={last ? "page" : undefined} title={c.label} className="truncate font-medium text-foreground max-sm:@max-[4rem]:sr-only">{c.label}</span>
              )}
              {!last && <ChevronRight aria-hidden className="size-3.5 shrink-0 text-fg-subtle" />}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
