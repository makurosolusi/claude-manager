import { NeedsBadge } from "@/components/needs.badge.tsx";
import { cn } from "@/lib/cn.ts";
import { NAV_ICON } from "@/lib/icon.map.ts";
import { hashHref } from "@/lib/hash.route.ts";
import { DEFAULT_RANGE, type Range } from "@/lib/range.ts";

const NAV = [
  { path: "/", label: "Overview", icon: NAV_ICON.overview, match: (p: string) => p === "/" },
  { path: "/projects", label: "Projects", icon: NAV_ICON.projects, match: (p: string) => p.startsWith("/projects") },
  { path: "/sessions", label: "Sessions", icon: NAV_ICON.sessions, match: (p: string) => p.startsWith("/sessions") },
  { path: "/agents", label: "Agents", icon: NAV_ICON.agents, match: (p: string) => p.startsWith("/agents") || p.startsWith("/policy") },
  { path: "/roles", label: "Roles", icon: NAV_ICON.roles, match: (p: string) => p.startsWith("/roles") },
  { path: "/managers", label: "Managers", icon: NAV_ICON.managers, match: (p: string) => p.startsWith("/managers") || p.startsWith("/live"), badge: true },
  { path: "/claude", label: "Claude", icon: NAV_ICON.claude, match: (p: string) => p.startsWith("/claude") },
  { path: "/machine", label: "Machine", icon: NAV_ICON.machine, match: (p: string) => p.startsWith("/machine") },
];

/** URL value for a range; the default is omitted so clean URLs stay clean. */
export const rangeParam = (r: Range) => (r === DEFAULT_RANGE ? undefined : r);

/** Main navigation links; the active one follows the current path and every link keeps the range. */
export function AppNav({ path, range }: { path: string; range: Range }) {
  return (
    <nav aria-label="Main" className="order-5 -mx-4 grid basis-full grid-cols-4 sm:grid-cols-8 lg:order-2 lg:mx-0 lg:flex lg:min-w-0 lg:flex-1 lg:basis-0 lg:gap-0.5">
      {NAV.map((n) => {
        const active = n.match(path);
        return (
          <a
            key={n.path}
            href={hashHref(n.path, { range: rangeParam(range) })}
            aria-current={active ? "page" : undefined}
            className={cn(
              "relative flex min-h-12 flex-col items-center justify-center gap-0.5 text-[11px] outline-hidden focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-solid focus-visible:outline-ring lg:inline-flex lg:min-h-0 lg:flex-row lg:gap-1.5 lg:rounded-md lg:px-1.5 lg:py-1 xl:px-2 lg:text-[13px] lg:whitespace-nowrap",
              active ? "text-foreground before:absolute before:inset-x-3 before:top-0 before:h-0.5 before:bg-foreground lg:bg-surface-hover lg:before:hidden" : "text-muted-foreground hover:text-foreground",
            )}
          >
            <n.icon aria-hidden className="size-4 lg:hidden lg:size-3.5 xl:block" />
            {n.label}
            {"badge" in n && <NeedsBadge />}
          </a>
        );
      })}
    </nav>
  );
}
