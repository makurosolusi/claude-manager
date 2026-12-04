import { Bot, Lock, ServerOff, WifiOff } from "lucide-react";
import { ClaudeLocation } from "@/components/claude.location.tsx";
import { Button } from "@/components/ui/button.tsx";

/** Hint a read-only dashboard shows in place of every button. */
export const CLI_HINT = "claude-manager run";

export function ListSkeleton() {
  return (
    <div role="status" className="flex flex-col gap-2">
      <span className="sr-only">Loading managers…</span>
      {[0, 1, 2].map((i) => <div key={i} className="h-14 animate-pulse rounded-lg border bg-muted/40" />)}
    </div>
  );
}

/** The host could not be reached (and the dashboard's own restart failed): the cause and one button. */
export function HostDownPanel({ cause, canWrite, busy, onStart, stoppedByOwner = false }: { cause: string; canWrite: boolean; busy: boolean; onStart: () => void; stoppedByOwner?: boolean }) {
  return (
    <div role="alert" className="flex flex-col items-start gap-3 rounded-lg border border-tone-danger-border bg-tone-danger-bg p-4 text-tone-danger-fg">
      <span className="flex items-center gap-2 font-medium"><ServerOff aria-hidden className="size-4" />{stoppedByOwner ? "Host stopped by you" : "The manager host is not running"}</span>
      <p className="text-sm">{stoppedByOwner ? "You stopped the host, so it stays down until you start it." : cause}</p>
      {canWrite && (
        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          <Button onClick={onStart} disabled={busy} className="min-h-11 w-full sm:min-h-0 sm:w-auto">{busy ? "Starting…" : "Start host"}</Button>
          <Button variant="outline" onClick={() => location.reload()} className="min-h-11 w-full sm:min-h-0 sm:w-auto">Reload</Button>
        </div>
      )}
      {!canWrite && <p className="text-sm">Start it from a terminal with <code className="font-mono">{CLI_HINT}</code>.</p>}
      <ClaudeLocation compact readOnly={!canWrite} onFound={canWrite && !stoppedByOwner ? onStart : undefined} />
    </div>
  );
}

/** Thin banner while the live socket reconnects. */
export function ReconnectBanner() {
  return (
    <div role="status" className="flex items-center gap-2 rounded-md border border-tone-warning-border bg-tone-warning-bg px-3 py-1 text-xs text-tone-warning-fg">
      <WifiOff aria-hidden className="size-3.5" />Live updates paused. Reconnecting…
    </div>
  );
}

export function EmptyManagers({ canWrite, onNew }: { canWrite: boolean; onNew: () => void }) {
  return (
    <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed p-8 text-center text-sm text-muted-foreground">
      <Bot aria-hidden className="size-5" />
      <p>No managers yet. Start one to plan work and hand it to workers.</p>
      {canWrite && <Button onClick={onNew} className="min-h-11 sm:min-h-0">New manager</Button>}
    </div>
  );
}

/** Read-only: no buttons, only the way to start a manager from a terminal. */
export function ReadOnlyHint() {
  return (
    <p className="flex items-center gap-2 text-xs text-muted-foreground">
      <Lock aria-hidden className="size-3.5" />Read-only here. Start managers from a terminal with <code className="font-mono">{CLI_HINT}</code>.
    </p>
  );
}
