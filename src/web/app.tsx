import { useMemo } from "react";
import { COST_NOTE } from "@/components/cost.cell.tsx";
import { ReadOnlyChip } from "@/components/readonly.chip.tsx";
import { RangePicker } from "@/components/range.picker.tsx";
import { SyncIndicator } from "@/components/sync.indicator.tsx";
import { ThemeToggle } from "@/components/theme.toggle.tsx";
import { bindNote } from "@/lib/app.bind.ts";
import { cn } from "@/lib/cn.ts";
import { hashHref, useHashRoute, withParams } from "@/lib/hash.route.ts";
import { SECOND_TICK_MS, useNow } from "@/lib/now.ts";
import { parseRange, sinceFor } from "@/lib/range.ts";
import type { SyncMeta } from "../server/dashboard.types.ts";
import { useSyncMeta, withPollError } from "@/lib/sync.meta.ts";
import { AppNav, rangeParam } from "./app.nav.tsx";
import { renderPage } from "./app.routes.tsx";

/** Shared by header, main and footer so their left/right edges line up exactly. */
const CONTAINER = "mx-auto w-full max-w-[1280px] px-4 sm:px-6";
/** Sync status with its own 1s clock, so "Synced Ns ago" ticks between polls without re-rendering the whole shell. */
function HeaderSync({ meta }: { meta: SyncMeta | undefined }) {
  return <SyncIndicator meta={meta} now={useNow(SECOND_TICK_MS)} />;
}

/** Dashboard shell: sticky header (nav, sync status, URL-backed range, theme), page switch, footer. */
export function App() {
  const route = useHashRoute();
  const { path, params } = route;
  const { meta, error, dataVersion } = useSyncMeta();
  const range = parseRange(params.get("range"));
  // dataVersion moves the window forward when new data lands, so "last 24h" stays current.
  const since = useMemo(() => sinceFor(range), [range, dataVersion]);
  const { tiers, roles } = meta ?? {};
  const sessionId = path.match(/^\/sessions\/(.+)$/)?.[1];
  const timeless = !!sessionId || path.startsWith("/live") || path.startsWith("/managers") || path.startsWith("/agents") || path.startsWith("/policy") || path.startsWith("/claude") || path.startsWith("/machine");

  const page = renderPage(route, { since, range, dataVersion, tiers, roles });

  return (
    <div className="flex min-h-dvh flex-col">
      <a href="#main" className="sr-only z-30 rounded-md bg-background px-3 py-2 text-sm focus:not-sr-only focus:fixed focus:left-4 focus:top-2 focus:outline-2 focus:outline-solid focus:outline-ring">Skip to content</a>
      <header className="sticky top-0 z-20 border-b bg-background/80 backdrop-blur">
        {/* <1024: row 1 = logo · sync · range · theme, row 2 = nav (4 columns, 2 rows below 640px; 8 columns up to 1023px; all links visible, tiles ≥80x48px). ≥1024: one h-12 row. */}
        <div className={cn(CONTAINER, "flex flex-wrap items-center gap-x-3 gap-y-0 lg:h-12 lg:flex-nowrap lg:gap-x-4")}>
          <a href={hashHref("/", { range: rangeParam(range) })} className="order-1 flex min-h-11 shrink-0 items-center gap-2 rounded-sm outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring lg:min-h-0">
            <span aria-hidden className="size-2.5 rounded-[2px] bg-brand" />
            <span className="font-mono text-[13px] font-semibold">claude-manager</span>
          </a>
          <AppNav path={path} range={range} />
          <div className="order-2 ml-auto flex items-center gap-2 lg:order-3">
            <ReadOnlyChip />
            <HeaderSync meta={withPollError(meta, error)} />
          </div>
          <div className="order-3 lg:order-4">
            <RangePicker
              value={range}
              disabled={timeless}
              onChange={(r) => {
                // Keep path and other params; a new range invalidates the current page number.
                location.hash = withParams(route, { range: rangeParam(r), page: undefined });
              }}
            />
          </div>
          <div className="order-4 lg:order-5">
            <ThemeToggle />
          </div>
        </div>
      </header>
      <main id="main" tabIndex={-1} className={cn(CONTAINER, "flex flex-col gap-6 py-6 outline-hidden")}>{page}</main>
      <footer className="mt-auto border-t">
        <div className={cn(CONTAINER, "flex flex-wrap justify-between gap-x-6 gap-y-1 py-4 text-xs text-fg-subtle")}>
          <span>Costs · {COST_NOTE}</span>
          <span>{bindNote(location.hostname, location.port)}</span>
        </div>
      </footer>
    </div>
  );
}
