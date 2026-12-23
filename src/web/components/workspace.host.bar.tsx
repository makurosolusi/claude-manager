import { WifiOff } from "lucide-react";
import { ClaudeLocation } from "@/components/claude.location.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Strip, useStartHost } from "@/components/workspace.states.tsx";
import { isStartCap } from "@/lib/host.words.ts";
import { hostState, type HostState } from "@/lib/system.status.ts";
import { refreshInbox, useInbox } from "@/lib/use.managers.ts";

/** Whether the service that runs Claude is up, as the top bar's chip knows it. */
export function useHostState(): HostState {
  const { error, loaded } = useInbox();
  return hostState(error, loaded);
}

/** Over the message box while the service that runs Claude is off: a message would go nowhere. What he types stays in the box. */
export function HostDownBar({ host, canStart, onStarted }: { host: HostState; canStart: boolean; onStarted?: () => void }) {
  const { busy, failure, start } = useStartHost(() => { refreshInbox(); onStarted?.(); });
  if (host !== "down" && host !== "stopped") return null;
  return (
    <>
    <Strip tone="warning" icon={WifiOff} action={canStart ? <Button size="sm" disabled={busy} onClick={() => void start()} className="max-sm:min-h-11">{busy ? "Starting…" : "Start"}</Button> : undefined}>
      Claude is not running{host === "stopped" ? ", because you stopped it" : ""}. {canStart ? "What you type stays here." : <>Start it from a terminal with <code className="font-mono">claude-manager run</code>.</>}
      {failure && <span role="alert" className="block text-tone-danger-fg">{isStartCap(failure) ? "It could not be started. Wait a minute, then try again." : failure}</span>}
    </Strip>
    {/* Shown only while Claude Code is not found; once it is, the service is started again (unless he stopped it). */}
    <ClaudeLocation compact readOnly={!canStart} onFound={canStart && host === "down" ? () => void start() : undefined} />
    </>
  );
}
