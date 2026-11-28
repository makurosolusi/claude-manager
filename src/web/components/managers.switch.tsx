import { cn } from "@/lib/cn.ts";
import { hashHref } from "@/lib/hash.route.ts";

const TABS = [
  { id: "managers", label: "Managers", path: "/managers" },
  { id: "live", label: "Live sessions", path: "/live" },
] as const;

/** Segmented switch shared by Managers and Live sessions (both live in the same nav slot). */
export function ViewSwitch({ active }: { active: (typeof TABS)[number]["id"] }) {
  return (
    <nav aria-label="Managers and live sessions" className="inline-flex self-start rounded-lg border bg-muted p-0.5">
      {TABS.map((t) => (
        <a
          key={t.id}
          href={hashHref(t.path)}
          aria-current={t.id === active ? "page" : undefined}
          className={cn(
            "inline-flex min-h-11 items-center rounded-md px-3 text-sm font-medium outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring sm:min-h-8",
            t.id === active ? "bg-background text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {t.label}
        </a>
      ))}
    </nav>
  );
}
