import { useState } from "react";
import { ServerOff } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { useWriteMode } from "@/lib/agent.write.ts";
import { HOST_DOWN_SAY } from "@/lib/host.down.ts";
import { startHost } from "@/lib/managers.client.ts";

/**
 * In place of what failed while the host is stopped: why, and one button that starts it. `onStarted` tries again.
 * `said` replaces the text where what failed was not a load.
 */
export function HostDownNotice({ onStarted, canStart, said }: { onStarted: () => void; canStart?: boolean; said?: string }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const writable = useWriteMode() !== false;
  const t = HOST_DOWN_SAY();
  const start = async () => {
    setBusy(true);
    setFailed(false);
    try {
      await startHost();
      onStarted();
    } catch (err) {
      console.warn(`starting the host failed: ${err instanceof Error ? err.message : String(err)}`);
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div role="alert" className="flex flex-col items-start gap-2 rounded-lg border border-tone-warning-border bg-tone-warning-bg p-4 text-sm text-tone-warning-fg">
      <p className="flex items-start gap-2"><ServerOff aria-hidden className="mt-0.5 size-4 shrink-0" />{said ?? t.cannotLoad}</p>
      {(canStart ?? writable) && <Button className="max-sm:min-h-11" disabled={busy} onClick={() => void start()}>{busy ? t.starting : t.start}</Button>}
      {failed && <p className="text-xs">{t.failed}</p>}
    </div>
  );
}
