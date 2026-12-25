import { WifiOff } from "lucide-react";
import { HostDownNotice } from "@/components/host.down.notice.tsx";
import { ManagersApiError } from "@/lib/managers.client.ts";
import { refreshInbox } from "@/lib/use.managers.ts";

/** Failed fetch of the inbox: the cause, or the stopped-host notice with its start button. */
export function NeedsError({ error, canStart }: { error: Error; canStart: boolean }) {
  if (error instanceof ManagersApiError && error.startHost) return <HostDownNotice canStart={canStart} onStarted={refreshInbox} />;
  return (
    <div role="alert" className="flex flex-col gap-2 rounded-lg border border-tone-warning-border bg-tone-warning-bg p-4 text-sm text-tone-warning-fg">
      <p className="flex items-start gap-2"><WifiOff aria-hidden className="mt-0.5 size-4 shrink-0" /><span className="min-w-0 break-words">{error.message}</span></p>
    </div>
  );
}
