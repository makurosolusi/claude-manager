import { useState } from "react";
import { Bot, GitBranch } from "lucide-react";
import { ConfirmDialog } from "@/components/confirm.dialog.tsx";
import { RelativeTime } from "@/components/relative.time.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import type { ToneKey } from "@/lib/color.tokens.ts";
import type { WorkerResult, WorkerVerb } from "@/lib/workers.client.ts";
import type { WorkerStatus, WorkerView } from "../../host/workers.types.ts";

const TONE: Record<WorkerStatus, ToneKey> = { running: "info", paused: "warning", stopped: "neutral", completed: "success", failed: "danger" };
const BTN = "max-sm:min-h-11 outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring";

/** Result line after an action: a refused outcome shows the host's reason. */
export function resultText(r: WorkerResult): string {
  if (r.outcome === "refused") return `Refused${r.reason ? `: ${r.reason}` : ""}`;
  return r.outcome[0]!.toUpperCase() + r.outcome.slice(1);
}

export interface RowProps {
  worker: WorkerView;
  readOnly: boolean;
  busy: boolean;
  /** Inline outcome of the last action on this row: a result or an error text. */
  note?: { text: string; bad: boolean };
  onAct: (verb: WorkerVerb, force?: boolean) => void;
}

/** One background worker: type, what it does, state badge, who changed it, last tool, age, and the buttons its state allows. */
export function WorkerRow({ worker: w, readOnly, busy, note, onAct }: RowProps) {
  const [confirm, setConfirm] = useState(false);
  const live = w.status === "running" || w.status === "paused";
  const canResume = w.status === "paused" || (w.status === "stopped" && w.by === "owner");
  const startedAt = new Date(w.startedAt).toISOString();
  return (
    <li className="flex min-w-0 flex-col gap-1 px-4 py-3">
      <span className="flex items-center gap-2 text-sm font-medium">
        <Bot aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="truncate">{w.type}</span>
        <span className="ml-auto flex shrink-0 gap-1">
          {w.unsafe && live && <ToneBadge tone="warning" icon={GitBranch}>in git op</ToneBadge>}
          <ToneBadge tone={TONE[w.status]} icon={Bot}>{w.status}</ToneBadge>
        </span>
      </span>
      {w.description && <span className="truncate text-xs text-muted-foreground">{w.description}</span>}
      <span className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
        {w.by && <span>by {w.by}</span>}
        {w.lastTool && <span className="truncate font-mono">{w.lastTool}</span>}
        <RelativeTime iso={startedAt} />
      </span>
      {!readOnly && (
        <span className="flex flex-wrap gap-2 pt-1">
          {w.status === "running" && <Button size="sm" variant="outline" disabled={busy} onClick={() => onAct("pause")} className={BTN}>Pause</Button>}
          {canResume && <Button size="sm" variant="outline" disabled={busy} onClick={() => onAct("resume")} className={BTN}>Resume</Button>}
          {live && <Button size="sm" variant="outline" disabled={busy || w.unsafe} onClick={() => onAct("stop")} className={BTN}>Stop</Button>}
          {live && w.unsafe && <Button size="sm" variant="outline" disabled={busy} onClick={() => setConfirm(true)} className={BTN}>Force stop</Button>}
        </span>
      )}
      {note && <span role="status" className={note.bad ? "text-xs break-words text-tone-danger-fg" : "text-xs break-words text-muted-foreground"}>{note.text}</span>}
      {confirm && (
        <ConfirmDialog
          open
          destructive
          title="Force stop this worker?"
          body="It is in the middle of a git operation. Stopping it now can leave a half-finished merge, rebase or lock file in the repository."
          confirmLabel="Force stop"
          onConfirm={() => { setConfirm(false); onAct("stop", true); }}
          onCancel={() => setConfirm(false)}
        />
      )}
    </li>
  );
}
