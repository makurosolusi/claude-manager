import { useState } from "react";
import { Hourglass } from "lucide-react";
import type { WorkerView } from "../../host/workers.types.ts";
import type { PoolAgent } from "../../server/divisions.types.ts";
import { Button } from "@/components/ui/button.tsx";
import { Strip } from "@/components/workspace.states.tsx";
import { plural } from "@/lib/format.ts";
import { listWorkers, workerAction, workerErrorText } from "@/lib/workers.client.ts";
import { plainTaskTitle } from "@/lib/worker.title.ts";
import { personaFor } from "@/lib/workspace.persona.ts";
import { askText, silentWorkers } from "@/lib/workspace.silent.ts";
import { taskText } from "@/lib/workspace.team.ts";

/** One line for work that is silent for too long: ask, or stop it. Both are his press; nothing happens by itself. */
export function SilentLine({ managerId, workers, pool, hidePaths, readOnly, onAsk, onWorkers }: {
  managerId: string; workers: readonly WorkerView[] | null; pool: readonly PoolAgent[]; hidePaths?: boolean; readOnly: boolean;
  /** Sends a message of his. */ onAsk: (text: string) => void; onWorkers: (list: WorkerView[]) => void;
}) {
  const [asked, setAsked] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const silent = silentWorkers(workers);
  const w = silent[0];
  if (!w) return null;
  const who = personaFor(w.type, pool).nickname;
  const task = plainTaskTitle(taskText(w.description.trim(), hidePaths));
  const stop = () => {
    setStopping(true);
    setError(null);
    workerAction(managerId, w.taskId, "stop").then(() => listWorkers(managerId)).then((r) => onWorkers(r.workers), (e: unknown) => setError(workerErrorText(e))).finally(() => setStopping(false));
  };
  return (
    <Strip tone="warning" icon={Hourglass} action={readOnly ? undefined : (
      <span className="flex gap-2">
        <Button size="sm" variant="outline" disabled={asked === w.taskId} onClick={() => { setAsked(w.taskId); onAsk(askText(plainTaskTitle(w.description.trim()) || who)); }} className="max-sm:min-h-11">{asked === w.taskId ? "Asked" : "Ask how it goes"}</Button>
        <Button size="sm" variant="outline" disabled={stopping} onClick={stop} className="max-sm:min-h-11">{stopping ? "Stopping…" : "Stop"}</Button>
      </span>
    )}>
      <span className="font-medium">{who}</span> has been quiet{w.idleMin ? ` for ${w.idleMin} min` : " for a while"}{task && <>: {task}</>}{silent.length > 1 && ` · ${plural(silent.length - 1, "other")} too`}
      {error && <span role="alert" className="block text-tone-danger-fg">{error}</span>}
    </Strip>
  );
}
