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
import { closeApp, plainLine, shownApps, suggestLine } from "@/lib/machine.apps.ts";
import { MACHINE_SAY, suggestText } from "@/lib/machine.words.ts";
import { PRIVACY_HIDDEN } from "@/lib/privacy.ts";

const TAP = "min-h-8";
type Ask = { app: AppRow; mode: "quit" | "force" } | null;

interface ItemProps { a: AppRow; cap: number; canClose: boolean; busy: boolean; ignored: boolean; onShow: () => void; onQuit: () => void; onForce: () => void }

function AppItem({ a, cap, canClose, busy, ignored, onShow, onQuit, onForce }: ItemProps) {
  const Lock = UI_ICON.lock;
  const t = MACHINE_SAY();
  return (
    <li className={cn("flex flex-col gap-0.5 border-t py-2 first:border-t-0", a.protected && "text-muted-foreground")}>
      <div className="flex items-center justify-between gap-3">
        <span className="flex min-w-0 items-center gap-1.5 text-sm font-medium">
          {a.protected && <Lock aria-hidden className="size-3.5 shrink-0" />}
          <span className="truncate" title={a.name}>{a.name}</span>
          {a.suggest && <ToneBadge tone="warning">{t.suggested}</ToneBadge>}
          {ignored && <ToneBadge tone="danger">{t.didntQuit}</ToneBadge>}
        </span>
        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{fmtBytes(a.memBytes)}</span>
      </div>
      {a.suggest
        ? <p className="text-xs"><span className="text-muted-foreground">{suggestText(a.suggest.why)}. </span>{suggestLine(a, cap)}</p>
        : <p className="text-xs text-muted-foreground">{plainLine(a)}</p>}
      {canClose && !a.protected && (
        <div className="flex gap-2 pt-1">
          <Button size="xs" variant="outline" disabled={busy} onClick={onShow} className={TAP} aria-label={t.showName(a.name)}>{t.show}</Button>
          <Button size="xs" variant="outline" disabled={busy} onClick={onQuit} className={TAP} aria-label={t.quitName(a.name)}>{t.quit}</Button>
          {ignored && <Button size="xs" variant="outline" disabled={busy} onClick={onForce} className={TAP} aria-label={t.forceName(a.name)}>{t.forceQuit}</Button>}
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
  const t = MACHINE_SAY();
  if (view.privacy) return <Panel title={t.apps}><p className="text-sm text-muted-foreground">{PRIVACY_HIDDEN}</p></Panel>;
  if (!view.supported) return <Panel title={t.apps}><EmptyState size="compact" icon={MonitorX} title={t.notYet} line={t.appsUnsupported} /></Panel>;
  if (view.error) return <Panel title={t.apps}><p className="text-sm text-muted-foreground">{view.error}</p></Panel>;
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
    <Panel title={t.apps} count={view.apps.length}>
      <p className="text-xs text-muted-foreground">
        {t.room(fmtBytes(view.availableBytes), view.cap)}
        {view.activitySince === null && t.watching}
        {view.metric === "rss" && t.readHigh}
      </p>
      {notice && <NoticeBar tone={notice.tone} onClose={() => setNotice(null)}>{notice.text}</NoticeBar>}
      {!suggested.length && <p className="text-sm">{t.nothingToClose}</p>}
      <ul className="flex flex-col">
        {[...suggested, ...others].map((a) => (
          <AppItem key={a.asn} a={a} cap={view.cap} canClose={!readOnly} busy={busy} ignored={ignored.has(a.asn)}
            onShow={() => void run(a, "show")} onQuit={() => setAsk({ app: a, mode: "quit" })} onForce={() => setAsk({ app: a, mode: "force" })} />
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">{t.appsNote}</p>
      <ConfirmDialog open={ask !== null} destructive busy={busy} title={`${(ask?.mode === "force" ? t.forceName : t.quitName)(ask?.app.name ?? "")}?`}
        body={ask?.mode === "force" ? t.forceWarning : t.quitWarning} confirmLabel={ask?.mode === "force" ? t.forceQuit : t.quit}
        onConfirm={() => ask && void run(ask.app, ask.mode)} onCancel={() => setAsk(null)} />
    </Panel>
  );
}
