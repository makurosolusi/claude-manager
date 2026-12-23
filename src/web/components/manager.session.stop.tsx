import { useState } from "react";
import { Square } from "lucide-react";
import { words } from "../../lang/lang.ts";
import type { ManagerRecord } from "../../host/host.types.ts";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { Button } from "@/components/ui/button.tsx";
import { confirmWords, stopBody, stopNeedsConfirm } from "@/lib/managers.actions.ts";

const SAY = words({ stop: "Stop" }, { stop: "Hentikan" });

/** Stop: confirms first while the manager is mid-turn or has workers running (same rule and copy as the Managers list). */
export function StopButton({ manager, workers = 0, busy, onStop }: { manager: ManagerRecord; workers?: number; busy: boolean; onStop: () => void }) {
  const [asking, setAsking] = useState(false);
  return (
    <>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => (stopNeedsConfirm(manager, workers) ? setAsking(true) : onStop())} className="max-sm:min-h-11"><Square aria-hidden /> {SAY().stop}</Button>
      <ConfirmDialog open={asking} destructive title={confirmWords().stopTitle} body={stopBody(workers)} confirmLabel={confirmWords().stopLabel} busy={busy} onConfirm={() => { setAsking(false); onStop(); }} onCancel={() => setAsking(false)} />
    </>
  );
}
