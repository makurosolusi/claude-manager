import { MonitorX } from "lucide-react";
import type { AppRow, AppsView } from "../../server/machine.types.ts";
import { EmptyState } from "@/components/empty.state.tsx";
import { Panel } from "@/components/panel.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { cn } from "@/lib/cn.ts";
import { UI_ICON } from "@/lib/icon.map.ts";
import { fmtBytes } from "@/lib/machine.ts";
import { APPS_NOTE, APPS_UNSUPPORTED, plainLine, shownApps, suggestLine } from "@/lib/machine.apps.ts";
import { PRIVACY_HIDDEN } from "@/lib/privacy.ts";

function AppItem({ a, cap }: { a: AppRow; cap: number }) {
  const Lock = UI_ICON.lock;
  return (
    <li className={cn("flex flex-col gap-0.5 border-t py-2 first:border-t-0", a.protected && "text-muted-foreground")}>
      <div className="flex items-center justify-between gap-3">
        <span className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
          {a.protected && <Lock aria-hidden className="size-3.5 shrink-0" />}
          <span className="truncate" title={a.name}>{a.name}</span>
          {a.suggest && <ToneBadge tone="warning">Suggested</ToneBadge>}
        </span>
        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{fmtBytes(a.memBytes)}</span>
      </div>
      {a.suggest
        ? <p className="text-xs"><span className="text-muted-foreground">{a.suggest.why}. </span>{suggestLine(a, cap)}</p>
        : <p className="text-xs text-muted-foreground">{plainLine(a)}</p>}
    </li>
  );
}

/** "Apps using memory": the biggest apps with a plain reason to close each suggested one. Read-only: it never closes anything. */
export function AppsPanel({ view }: { view: AppsView }) {
  if (view.privacy) return <Panel title="Apps using memory"><p className="text-sm text-muted-foreground">{PRIVACY_HIDDEN}</p></Panel>;
  if (!view.supported) return <Panel title="Apps using memory"><EmptyState size="compact" icon={MonitorX} title="Not supported yet" line={APPS_UNSUPPORTED} /></Panel>;
  if (view.error) return <Panel title="Apps using memory"><p className="text-sm text-muted-foreground">{view.error}</p></Panel>;
  const { suggested, others } = shownApps(view);
  return (
    <Panel title="Apps using memory" count={view.apps.length}>
      <p className="text-xs text-muted-foreground">
        {fmtBytes(view.availableBytes)} available, room for {view.cap} worker{view.cap === 1 ? "" : "s"}.
        {view.activitySince === null && " Watching which app you use, so suggestions start in about 15 minutes."}
        {view.metric === "rss" && " Sizes may read high."}
      </p>
      {!suggested.length && <p className="text-sm">Nothing to close right now.</p>}
      <ul className="flex flex-col">{[...suggested, ...others].map((a) => <AppItem key={a.asn} a={a} cap={view.cap} />)}</ul>
      <p className="text-xs text-muted-foreground">{APPS_NOTE}</p>
    </Panel>
  );
}
