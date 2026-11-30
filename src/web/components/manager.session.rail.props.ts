import type { ManagerRecord } from "../../host/host.types.ts";
import type { SessionViewProps } from "@/components/manager.session.view.tsx";

/** The project brain key the status view carries (`brainKey`); undefined from a host without brains. */
export const brainKeyOf = (m: object): string | undefined => {
  const v = (m as { brainKey?: unknown }).brainKey;
  return typeof v === "string" && v ? v : undefined;
};

/** What the page's four panels take from the session: team, timeline, memory and abilities inputs. */
export function panelProps(p: SessionViewProps, onPrefill?: (text: string) => void) {
  const { manager: m, view } = p;
  const brainKey = brainKeyOf(m satisfies ManagerRecord);
  const brainUpdates = view.chat.messages.filter((x) => x.system === "brain").length;
  // Grows with each thing the Timeline could list: a finished turn, a brain update, a worker, an answered approval.
  const tick = view.footers.length + brainUpdates + (view.workerViews?.length ?? 0) + p.approvals.filter((a) => a.status !== "pending").length;
  return {
    team: { manager: m, workers: view.workers, workerViews: view.workerViews, onWorkers: p.onWorkers, tools: view.chat.tools, readOnly: p.readOnly, onPrefill },
    timeline: { managerId: m.id, brainKey, approvals: p.approvals, deviceNames: p.deviceNames, tick },
    memory: { brainKey, managerId: m.id, readOnly: p.readOnly, refresh: brainUpdates, checkpointBusy: p.busy === "checkpoint", onCheckpoint: p.actions.checkpoint },
    abilities: { manager: m, workers: view.workerViews },
  };
}
