import type { ManagerRecord } from "../../host/host.types.ts";
import type { WorkerView } from "../../host/workers.types.ts";
import { AgentAvatar } from "@/components/agent.avatar.tsx";
import type { WorkerGroup } from "@/components/manager.session.model.tsx";
import { LiveWorkers } from "@/components/manager.session.worker.list.tsx";
import { WorkersList } from "@/components/manager.session.workers.tsx";
import { ToneBadge } from "@/components/tone.badge.tsx";
import { fmtProject } from "@/lib/format.ts";
import type { ToolCall } from "@/lib/managers.model.ts";
import { managerStatus, runningOf } from "@/lib/managers.status.ts";
import { useNow } from "@/lib/now.ts";

/** What "Message via manager" puts in the chat box; the owner finishes and sends it. */
export const viaManagerText = (w: Pick<WorkerView, "type" | "description">): string =>
  w.description ? `Tell the ${w.type} working on '${w.description}': ` : `Tell the ${w.type}: `;

interface Props {
  manager: ManagerRecord;
  workers: WorkerGroup[];
  /** Null/absent from an older host. */
  workerViews?: WorkerView[] | null;
  onWorkers?: (list: WorkerView[]) => void;
  tools: Record<string, ToolCall>;
  readOnly: boolean;
  /** Puts a text in the chat box without sending it; absent when there is no chat box. */
  onPrefill?: (text: string) => void;
}

/** Team tab: the manager and, under it, its workers. */
export function TeamPanel({ manager: m, workers, workerViews, onWorkers, tools, readOnly, onPrefill }: Props) {
  const status = managerStatus(m, useNow(), runningOf(workerViews));
  return (
    <ul aria-label="Team" className="flex flex-col">
      <li>
        <div className="flex min-w-0 items-center gap-3 px-4 py-3">
          <AgentAvatar role={m.agent} manager size={32} decorative />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-sm font-medium">{m.name ?? fmtProject(m.cwd)}</span>
            <span className="text-xs text-muted-foreground">{m.agent}</span>
          </span>
          <ToneBadge tone={status.tone}>{status.label}</ToneBadge>
        </div>
        <div className="ml-4 border-l sm:ml-8">
          {workerViews
            ? <LiveWorkers managerId={m.id} workers={workerViews} readOnly={readOnly} onWorkers={onWorkers} onMessage={onPrefill && ((w) => onPrefill(viaManagerText(w)))} />
            : <WorkersList workers={workers} tools={tools} />}
        </div>
      </li>
    </ul>
  );
}
