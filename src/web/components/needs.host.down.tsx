import { useState } from "react";
import { WifiOff } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { ManagersApiError, startHost } from "@/lib/managers.client.ts";
import { refreshInbox } from "@/lib/use.managers.ts";
import { words } from "../../lang/lang.ts";

const SAY = words(
  { down: (why: string) => `The manager host is not running: ${why}`, start: "Start host" },
  { down: (why) => `Host manager tidak berjalan: ${why}`, start: "Jalankan host" },
);

/** Failed fetch of the inbox: the cause, plus **Start host** when the host is simply not running. */
export function NeedsError({ error, canStart }: { error: Error; canStart: boolean }) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const down = error instanceof ManagersApiError && error.startHost;
  const start = async () => {
    setBusy(true);
    setFailure(null);
    try { await startHost(); refreshInbox(); } catch (e) { setFailure((e as Error).message); } finally { setBusy(false); }
  };
  return (
    <div role="alert" className="flex flex-col gap-2 rounded-lg border border-tone-warning-border bg-tone-warning-bg p-4 text-sm text-tone-warning-fg">
      <p className="flex items-start gap-2"><WifiOff aria-hidden className="mt-0.5 size-4 shrink-0" /><span className="min-w-0 break-words">{down ? SAY().down(error.serverMessage) : error.message}</span></p>
      {down && canStart && <Button className="max-sm:min-h-11 sm:w-fit" disabled={busy} onClick={() => void start()}>{SAY().start}</Button>}
      {failure && <p className="text-xs break-words">{failure}</p>}
    </div>
  );
}
