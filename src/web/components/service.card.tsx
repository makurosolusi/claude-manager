import { useCallback, useEffect, useState } from "react";
import { Check, CircleSlash, Lock, Server, TriangleAlert } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { TAP } from "@/components/claude.ui.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { Panel } from "@/components/panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { UI_ICON } from "@/lib/icon.map.ts";
import { SERVICE_SAY, getService, pollService, runService, serviceError, serviceView, settled, type ServiceAction, type ServiceStatus } from "@/lib/service.client.ts";

const DANGER = "border-tone-danger-border bg-tone-danger-bg text-tone-danger-fg hover:bg-tone-danger-bg/70";

interface ViewProps {
  status: ServiceStatus | null; readOnly: boolean; pending: ServiceAction | null; error: string | null; confirming: boolean;
  onRun: (a: "install" | "restart") => void; onAskStop: () => void; onConfirmStop: () => void; onCancelStop: () => void; onCloseError: () => void;
}

/** Presentational card: everything comes from props, so it renders to a string in tests. */
export function ServiceCardView({ status, readOnly, pending, error, confirming, onRun, onAskStop, onConfirmStop, onCancelStop, onCloseError }: ViewProps) {
  const v = status ? serviceView(status, readOnly) : null;
  const busy = pending !== null;
  const t = SERVICE_SAY();
  return (
    <Panel icon={Server} title={t.title}className="[&_h2]:text-sm [&_h2]:text-foreground">
      <p className="text-sm text-muted-foreground">{t.subtitle}</p>
      {error && <NoticeBar tone="danger" onClose={onCloseError}>{error}</NoticeBar>}
      <div aria-live="polite" className="flex min-w-0 flex-col gap-2 text-sm">
        {!v ? <p>{t.loading}</p> : busy ? <p>{t.restarting}</p> : <p className={`flex items-center gap-1.5 ${TONE_CLASSES[v.tone].text}`}>{v.tone === "success" ? <Check aria-hidden className="size-3.5 shrink-0" /> : v.tone === "neutral" ? <CircleSlash aria-hidden className="size-3.5 shrink-0" /> : <TriangleAlert aria-hidden className="size-3.5 shrink-0" />}<span className="min-w-0">{v.text}</span></p>}
        {v?.details && !busy && status && (
          <dl className="grid min-w-0 gap-1 text-xs text-muted-foreground">
            {status.pid !== undefined && <div>{t.process} {status.pid}</div>}
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span>{t.logFile}</span><code className="min-w-0 flex-1 break-all">{status.logPath}</code>
              <CopyLog path={status.logPath} />
            </div>
          </dl>
        )}
      </div>
      {v?.notice && <NoticeBar tone="warning" onClose={() => {}} autoDismissMs={0}>{v.notice}</NoticeBar>}
      {readOnly && status?.supported && <span className={`inline-flex w-fit items-center gap-1 rounded-full px-2 py-0.5 text-xs ${TONE_CLASSES.neutral.badge}`}><Lock aria-hidden className="size-3 shrink-0" />{t.readOnlyChip}</span>}
      {v && v.buttons.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {v.buttons.map((b) => b === "uninstall"
            ? <Button key={b} variant="outline" disabled={busy} onClick={onAskStop} className={`${TAP} ml-auto ${DANGER}`}>{t[b]}</Button>
            : <Button key={b} variant={b === "install" || !status?.running ? "default" : "outline"} disabled={busy} onClick={() => onRun(b)} className={TAP}>{t[b]}</Button>)}
        </div>
      )}
      <ConfirmDialog open={confirming} title={t.stopTitle} body={t.stopBody} confirmLabel={t.uninstall} destructive busy={busy} onConfirm={onConfirmStop} onCancel={onCancelStop} />
    </Panel>
  );
}

function CopyLog({ path }: { path: string }) {
  const [done, setDone] = useState(false);
  const t = SERVICE_SAY();
  return (
    <Button size="xs" variant="outline" aria-label={t.copyAria(path)} className={TAP} onClick={() => {
      void navigator.clipboard?.writeText(path).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }, (e: unknown) => console.warn("copy failed", e));
    }}><UI_ICON.copy aria-hidden />{done ? t.copied : t.copy}</Button>
  );
}

/** Loads the status, runs install/restart/uninstall, then polls until the server reports the result. */
export function ServiceCard({ readOnly }: { readOnly: boolean }) {
  const [status, setStatus] = useState<ServiceStatus | null>(null);
  const [pending, setPending] = useState<ServiceAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const load = useCallback(() => getService().then(setStatus, (e: unknown) => setError(serviceError("load", e))), []);
  useEffect(() => { void load(); }, [load]);

  const run = async (a: ServiceAction) => {
    setConfirming(false); setError(null); setPending(a);
    try {
      let s = await runService(a);
      if (!settled[a](s)) s = (await pollService(settled[a])) ?? s;
      setStatus(s);
      if (!settled[a](s)) setError(SERVICE_SAY().late(SERVICE_SAY()[a]));
    } catch (e) { setError(serviceError(a, e)); } finally { setPending(null); }
  };
  return <ServiceCardView status={status} readOnly={readOnly} pending={pending} error={error} confirming={confirming} onRun={(a) => void run(a)} onAskStop={() => setConfirming(true)} onConfirmStop={() => void run("uninstall")} onCancelStop={() => setConfirming(false)} onCloseError={() => setError(null)} />;
}
