import { MonitorX } from "lucide-react";
import { useState } from "react";
import type { AppQuitTarget, AppRow, AppsView } from "../../server/machine.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { EmptyState } from "@/components/empty.state.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { Panel } from "@/components/panel.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { cn } from "@/lib/cn.ts";
import { UI_ICON } from "@/lib/icon.map.ts";
import { fmtBytes, machineError } from "@/lib/machine.ts";
import { APPS_NOTE, APPS_UNSUPPORTED, FORCE_WARNING, QUIT_WARNING, closeApp, plainLine, shownApps, suggestLine } from "@/lib/machine.apps.ts";
import { PRIVACY_HIDDEN } from "@/lib/privacy.ts";

const TAP = "min-h-8";
type Ask = { app: AppRow; mode: "quit" | "force" } | null;

interface ItemProps { a: AppRow; cap: number; canClose: boolean; busy: boolean; ignored: boolean; onShow: () => void; onQuit: () => void; onForce: () => void }

function AppItem({ a, cap, canClose, busy, ignored, onShow, onQuit, onForce }: ItemProps) {
  const Lock = UI_ICON.lock;
  return (
    <li className={cn("flex flex-col gap-0.5 border-t py-2 first:border-t-0", a.protected && "text-muted-foreground")}>
      <div className="flex items-center justify-between gap-3">
        <span className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
          {a.protected && <Lock aria-hidden className="size-3.5 shrink-0" />}
          <span className="truncate" title={a.name}>{a.name}</span>
          {a.suggest && <ToneBadge tone="warning">Suggested</ToneBadge>}
          {ignored && <ToneBadge tone="danger">Didn't quit</ToneBadge>}
        </span>
        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{fmtBytes(a.memBytes)}</span>
      </div>
      {a.suggest
        ? <p className="text-xs"><span className="text-muted-foreground">{a.suggest.why}. </span>{suggestLine(a, cap)}</p>
        : <p className="text-xs text-muted-foreground">{plainLine(a)}</p>}
      {canClose && !a.protected && (
        <div className="flex gap-2 pt-1">
          <Button size="xs" variant="outline" disabled={busy} onClick={onShow} className={TAP} aria-label={`Show ${a.name}`}>Show</Button>
          <Button size="xs" variant="outline" disabled={busy} onClick={onQuit} className={TAP} aria-label={`Quit ${a.name}`}>Quit</Button>
          {ignored && <Button size="xs" variant="outline" disabled={busy} onClick={onForce} className={TAP} aria-label={`Force quit ${a.name}`}>Force quit</Button>}
        </div>
      )}
    </li>
  );
}

/** "Apps using memory": the biggest apps; Show, Quit and (after an ignored quit) Force quit for the ones that aren't protected. Each asks first, and the server rechecks the app. */
export function AppsPanel({ view, readOnly = true, onChanged }: { view: AppsView; readOnly?: boolean; onChanged?: () => void }) {
  const [ask, setAsk] = useState<Ask>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: "success" | "danger" | "warning"; text: string } | null>(null);
  const [ignored, setIgnored] = useState<ReadonlySet<string>>(new Set());
  if (view.privacy) return <Panel title="Apps using memory"><p className="text-sm text-muted-foreground">{PRIVACY_HIDDEN}</p></Panel>;
  if (!view.supported) return <Panel title="Apps using memory"><EmptyState size="compact" icon={MonitorX} title="Not supported yet" line={APPS_UNSUPPORTED} /></Panel>;
  if (view.error) return <Panel title="Apps using memory"><p className="text-sm text-muted-foreground">{view.error}</p></Panel>;
  const { suggested, others } = shownApps(view);

  async function run(a: AppRow, mode: AppQuitTarget["mode"]) {
    setBusy(true);
    try {
      const r = await closeApp(a, mode);
      if (r.outcome === "still-running") setIgnored((s) => new Set(s).add(a.asn));
      else setIgnored((s) => { const n = new Set(s); n.delete(a.asn); return n; });
      setNotice({ tone: r.outcome === "refused" || r.outcome === "still-running" ? "warning" : "success", text: r.message });
    } catch (e) {
      setNotice({ tone: "danger", text: machineError(e) });
    } finally {
      setBusy(false);
      setAsk(null);
      onChanged?.();
    }
  }

  return (
    <Panel title="Apps using memory" count={view.apps.length}>
      <p className="text-xs text-muted-foreground">
        {fmtBytes(view.availableBytes)} available, room for {view.cap} worker{view.cap === 1 ? "" : "s"}.
        {view.activitySince === null && " Watching which app you use, so suggestions start in about 15 minutes."}
        {view.metric === "rss" && " Sizes may read high."}
      </p>
      {notice && <NoticeBar tone={notice.tone} onClose={() => setNotice(null)}>{notice.text}</NoticeBar>}
      {!suggested.length && <p className="text-sm">Nothing to close right now.</p>}
      <ul className="flex flex-col">
        {[...suggested, ...others].map((a) => (
          <AppItem key={a.asn} a={a} cap={view.cap} canClose={!readOnly} busy={busy} ignored={ignored.has(a.asn)}
            onShow={() => void run(a, "show")} onQuit={() => setAsk({ app: a, mode: "quit" })} onForce={() => setAsk({ app: a, mode: "force" })} />
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">{APPS_NOTE}</p>
      <ConfirmDialog open={ask !== null} destructive busy={busy} title={`${ask?.mode === "force" ? "Force quit" : "Quit"} ${ask?.app.name ?? ""}?`}
        body={ask?.mode === "force" ? FORCE_WARNING : QUIT_WARNING} confirmLabel={ask?.mode === "force" ? "Force quit" : "Quit"}
        onConfirm={() => ask && void run(ask.app, ask.mode)} onCancel={() => setAsk(null)} />
    </Panel>
  );
}
