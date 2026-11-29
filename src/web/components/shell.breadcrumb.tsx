import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/cn.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { rangeParam, type Range } from "@/lib/range.ts";
import { crumbs } from "@/lib/shell.routes.ts";

/** Breadcrumb for the current route: parent crumbs link (keeping the range), the last one is the page. Parents hide on phones, the leaf truncates. */
export function Breadcrumb({ path, range }: { path: string; range: Range }) {
  const items = crumbs(path);
  return (
    <nav aria-label="Breadcrumb" className="min-w-0 flex-1">
      <ol className="flex min-w-0 items-center gap-1.5 text-[13px]">
        {items.map((c, i) => {
          const last = i === items.length - 1;
          return (
            <li key={c.label} className={cn("flex min-w-0 items-center gap-1.5", !last && "max-sm:hidden")}>
              {c.path && !last ? (
                <a href={hashHref(c.path, { range: rangeParam(range) })} className="rounded-sm text-muted-foreground outline-hidden hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">{c.label}</a>
              ) : (
                <span aria-current={last ? "page" : undefined} title={c.label} className="truncate font-medium text-foreground">{c.label}</span>
              )}
              {!last && <ChevronRight aria-hidden className="size-3.5 shrink-0 text-fg-subtle" />}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
