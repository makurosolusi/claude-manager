import { useState } from "react";
import { CircleCheck, SquareTerminal } from "lucide-react";
import { Mark } from "@/components/workspace.dock.marks.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { Button } from "@/components/ui/button.tsx";
import { dismissShell } from "@/lib/shells.client.ts";
import { cmdSummary, endedText, helperName } from "@/lib/shells.view.ts";
import type { ShellInfo } from "../../host/shells.types.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ dismiss: "Dismiss" }, { dismiss: "Tutup" });

/** A background command that finished without the chat hearing of it: its name, when it ended (a fixed time, no running clock) and, for the owner, Dismiss. */
export function EndedShellRow({ info, managerId, readOnly, onOpen }: { info: ShellInfo; managerId: string; readOnly: boolean; onOpen?: (taskId: string) => void }) {
  const [gone, setGone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (gone) return null;
  const dismiss = async () => {
    try { await dismissShell(managerId, info.taskId); setGone(true); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  const name = cmdSummary(info.cmd) || info.cmd.slice(0, 60);
  const helper = helperName(info);
  return (
    <div className="flex w-full min-w-0 items-center gap-2 rounded-md bg-foreground/[0.04] px-2 py-1 text-sm text-muted-foreground">
      <SquareTerminal aria-hidden className="size-4 shrink-0" />
      <button type="button" onClick={() => onOpen?.(info.taskId)} disabled={!onOpen} title={info.cmd.slice(0, 300)} className="flex min-w-0 flex-1 flex-col text-left">
        <span className="truncate font-medium">{name}{helper && ` · ${helper}`}</span>
        <span className="text-xs tabular-nums"><Mark icon={CircleCheck} />{endedText(info.endedAt!)} · <RelativeTime iso={new Date(info.endedAt!).toISOString()} /></span>
      </button>
      {error && <span role="alert" className="text-xs text-tone-danger-fg">{error}</span>}
      {!readOnly && <Button size="sm" variant="outline" onClick={() => void dismiss()} className="max-sm:min-h-11">{SAY().dismiss}</Button>}
    </div>
  );
}
