import { useCallback, useEffect, useState } from "react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { TAP } from "@/components/claude.ui.tsx";
import { NoticeBar } from "@/components/notice.bar.tsx";
import { Panel } from "@/components/panel.tsx";
import { Button } from "@/components/ui/button.tsx";
import { TONE_CLASSES } from "@/lib/color.tokens.ts";
import { UI_ICON } from "@/lib/icon.map.ts";
import { ACTION_LABEL, READ_ONLY_CHIP, RESTARTING, STOP_CONFIRM, getService, pollService, runService, serviceError, serviceView, settled, type ServiceAction, type ServiceStatus } from "@/lib/service.client.ts";

export const SERVICE_TITLE = "Run in the background";
export const SERVICE_SUBTITLE = "Keep the dashboard running after you close the terminal and start it when you log in.";
const DANGER = "border-tone-danger-border bg-tone-danger-bg text-tone-danger-fg hover:bg-tone-danger-bg/70";

interface ViewProps {
  status: ServiceStatus | null; readOnly: boolean; pending: ServiceAction | null; error: string | null; confirming: boolean;
  onRun: (a: "install" | "restart") => void; onAskStop: () => void; onConfirmStop: () => void; onCancelStop: () => void; onCloseError: () => void;
}

/** Presentational card: everything comes from props, so it renders to a string in tests. */
export function ServiceCardView({ status, readOnly, pending, error, confirming, onRun, onAskStop, onConfirmStop, onCancelStop, onCloseError }: ViewProps) {
  const v = status ? serviceView(status, readOnly) : null;
  const busy = pending !== null;
  return (
    <Panel title={SERVICE_TITLE}>
      <p className="text-sm text-muted-foreground">{SERVICE_SUBTITLE}</p>
      {error && <NoticeBar tone="danger" onClose={onCloseError}>{error}</NoticeBar>}
      <div aria-live="polite" className="flex min-w-0 flex-col gap-2 text-sm">
        {!v ? <p>Loading…</p> : busy ? <p>{RESTARTING}</p> : <p className={TONE_CLASSES[v.tone].text}>{v.text}</p>}
        {v?.details && !busy && status && (
          <dl className="grid min-w-0 gap-1 text-xs text-muted-foreground">
            {status.pid !== undefined && <div>Process {status.pid}</div>}
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span>Log file</span><code className="min-w-0 flex-1 break-all">{status.logPath}</code>
              <CopyLog path={status.logPath} />
            </div>
          </dl>
        )}
      </div>
      {v?.notice && <NoticeBar tone="warning" onClose={() => {}} autoDismissMs={0}>{v.notice}</NoticeBar>}
      {readOnly && status?.supported && <span className={`w-fit rounded-full border px-2 py-0.5 text-xs ${TONE_CLASSES.neutral.badge}`}>{READ_ONLY_CHIP}</span>}
      {v && v.buttons.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          {v.buttons.map((b) => b === "uninstall"
            ? <Button key={b} variant="outline" disabled={busy} onClick={onAskStop} className={`${TAP} ml-auto ${DANGER}`}>{ACTION_LABEL[b]}</Button>
            : <Button key={b} variant={b === "install" || !status?.running ? "default" : "outline"} disabled={busy} onClick={() => onRun(b)} className={TAP}>{ACTION_LABEL[b]}</Button>)}
        </div>
      )}
      <ConfirmDialog open={confirming} title="Stop running in the background?" body={STOP_CONFIRM} confirmLabel="Stop running in the background" destructive busy={busy} onConfirm={onConfirmStop} onCancel={onCancelStop} />
    </Panel>
  );
}

function CopyLog({ path }: { path: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button size="xs" variant="outline" aria-label={`Copy log path ${path}`} className={TAP} onClick={() => {
      void navigator.clipboard?.writeText(path).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }, (e: unknown) => console.warn("copy failed", e));
    }}><UI_ICON.copy aria-hidden />{done ? "Copied" : "Copy path"}</Button>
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
      if (!settled[a](s)) setError(`${ACTION_LABEL[a === "uninstall" ? "uninstall" : a]} did not finish in 30 seconds. Check the log file, then try again.`);
    } catch (e) { setError(serviceError(a, e)); } finally { setPending(null); }
  };
  return <ServiceCardView status={status} readOnly={readOnly} pending={pending} error={error} confirming={confirming} onRun={(a) => void run(a)} onAskStop={() => setConfirming(true)} onConfirmStop={() => void run("uninstall")} onCancelStop={() => setConfirming(false)} onCloseError={() => setError(null)} />;
}
