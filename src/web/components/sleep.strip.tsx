import { useState } from "react";
import { Moon } from "lucide-react";
import { ActMark } from "@/components/act.mark.tsx";
import { Strip } from "@/components/workspace.states.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { sleepStripText } from "@/lib/policy.status.ts";
import { policyFailure, wakeUp } from "@/lib/policy.write.ts";
import { refreshSleep, useSleep } from "@/lib/sleep.live.ts";

const WAKE = "inline-flex min-h-8 items-center gap-1.5 rounded-md border border-current/40 px-2.5 text-sm font-medium hover:bg-foreground/10 focus-ring disabled:opacity-50 max-sm:min-h-11";

/** "Owner asleep until 07:00 · Wake", under the workspace header while a sleep is current; nothing while awake. Read-only dashboards get the words without the button. */
export function SleepStrip() {
  const { state } = useSleep();
  const writable = useWriteMode();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const text = sleepStripText(state?.sleep);
  if (!state || !text) return null;
  const wake = async () => {
    setBusy(true);
    setError(null);
    try { await wakeUp(state.etag); } catch (e) { setError(policyFailure(e).text); } finally { setBusy(false); }
    void refreshSleep();
  };
  const action = writable ? <button type="button" disabled={busy} onClick={() => void wake()} className={WAKE}>{busy && <ActMark act="run" className="text-current" />}{busy ? "Waking…" : "Wake"}</button> : undefined;
  return (
    <div data-sleep-strip="" className="flex-none px-2 pt-2 sm:px-3">
      <Strip tone="info" icon={Moon} action={action}>{text}{error && <span role="alert"> · {error}</span>}</Strip>
    </div>
  );
}
