import type { ManagerRecord } from "../../host/host.types.ts";
import type { WorkerView } from "../../host/workers.types.ts";
import type { SessionActions } from "@/components/manager.session.actions.tsx";
import type { ChatView } from "@/components/manager.session.model.tsx";

/** The project brain key the status view carries (`brainKey`); undefined from a host without brains. */
export const brainKeyOf = (m: object): string | undefined => {
  const v = (m as { brainKey?: unknown }).brainKey;
  return typeof v === "string" && v ? v : undefined;
};

/** Props shared by the workers rail and the mobile sheet: the worker list, its refetch hook and the brain panel's inputs. */
export function railProps(m: ManagerRecord, view: ChatView, o: { readOnly: boolean; busy: string | null; onWorkers?: (list: WorkerView[]) => void }, a: SessionActions) {
  return {
    manager: { id: m.id, agent: m.agent },
    workers: view.workers,
    workerViews: view.workerViews,
    onWorkers: o.onWorkers,
    tools: view.chat.tools,
    brain: {
      brainKey: brainKeyOf(m),
      managerId: m.id,
      readOnly: o.readOnly,
      refresh: view.chat.messages.filter((x) => x.system === "brain").length,
      checkpointBusy: o.busy === "checkpoint",
      onCheckpoint: a.checkpoint,
    },
  };
}
