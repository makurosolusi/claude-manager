import { useEffect, useState } from "react";
import { Settings2 } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { Popover } from "@/components/ui/popover.tsx";
import { useApi } from "@/lib/api.client.ts";
import { ApiWriteError, sendJson } from "@/lib/api.write.ts";
import { cn } from "@/lib/cn.ts";

export const AUTOPILOT_PATH = "/api/autopilot";
export const AUTOPILOT_HELP = "Brings managers back and cleans up after agents.";
interface AutopilotState { autopilot: boolean; etag: string }

interface SwitchProps { on: boolean; busy: boolean; readOnly: boolean; error?: string | null; onChange: (on: boolean) => void }

/** The Autopilot switch (presentational); a 44px tap row on phones. */
export function AutopilotSwitch({ on, busy, readOnly, error, onChange }: SwitchProps) {
  return (
    <div className="flex flex-col gap-0.5 text-sm">
      <label className="inline-flex items-center gap-2 font-medium max-sm:min-h-11">
        <input type="checkbox" role="switch" checked={on} disabled={busy || readOnly} onChange={(e) => onChange(e.target.checked)}
          className={cn("size-4 accent-primary outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring")} />
        Autopilot
      </label>
      <span className="text-xs text-muted-foreground">{AUTOPILOT_HELP}</span>
      {error && <span role="alert" className="text-xs text-tone-danger-fg">{error}</span>}
    </div>
  );
}

/** Autopilot switch wired to GET/PATCH /api/autopilot (etag in If-Match; a stale save reloads the current value). */
export function AutopilotSetting({ readOnly, onChange }: { readOnly: boolean; /** Called with the saved value once it is known and after each change. */ onChange?: (on: boolean) => void }) {
  const [tick, setTick] = useState(0);
  const { data } = useApi<AutopilotState>(AUTOPILOT_PATH, {}, tick);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const saved = data?.autopilot;
  useEffect(() => { if (saved !== undefined) onChange?.(saved); }, [saved]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!data) return null;
  const change = async (value: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await sendJson("PATCH", AUTOPILOT_PATH, { autopilot: value }, data.etag);
    } catch (err) {
      setError(err instanceof ApiWriteError ? (err.status === 412 ? "Settings changed since this page loaded." : err.serverMessage) : (err as Error).message);
    } finally {
      setTick((t) => t + 1);
      setBusy(false);
    }
  };
  return <AutopilotSwitch on={data.autopilot} busy={busy} readOnly={readOnly} error={error} onChange={(v) => void change(v)} />;
}

export const AUTOPILOT_DETAIL = "When on, managers a host restart interrupted resume on their own, one stuck in a crash loop is retried after a cool-down, and a due project reminder wakes its manager. A manager the budget paused stays paused.";

/** Header settings button: the Autopilot switch and what it does, in a popover. */
export function AutopilotPopover({ readOnly }: { readOnly: boolean }) {
  return (
    <Popover
      label="Manager settings"
      align="end"
      trigger={(t) => <Button variant="outline" {...t} className="max-sm:min-h-11"><Settings2 aria-hidden />Autopilot</Button>}
    >
      <div className="flex w-80 max-w-full flex-col gap-2 p-3">
        <AutopilotSetting readOnly={readOnly} />
        <p className="text-xs text-muted-foreground">{AUTOPILOT_DETAIL}</p>
      </div>
    </Popover>
  );
}
