// Helpers that say nothing for too long, by the watchdog's own measure (`stalled`: no heartbeat past STALL_AFTER_MS).
import { useEffect } from "react";
import type { WorkerView } from "../../host/workers.types.ts";
import { words } from "../../lang/lang.ts";
import { startVisiblePoll } from "./poll.visible.ts";
import { listWorkers } from "./workers.client.ts";
import { workingNow } from "./workspace.team.ts";

/** A silent helper sends no event, so while one works its state is read again this often (from the host, no model). */
export const SILENT_POLL_MS = 60_000;

/** Longest silent first. */
export const silentWorkers = (workers: readonly WorkerView[] | null): WorkerView[] =>
  (workers ?? []).filter((w) => w.status === "running" && w.stalled === true).sort((a, b) => (b.idleMin ?? 0) - (a.idleMin ?? 0));

const SAY = words(
  { ask: (task: string) => `How is it going with "${task}"? It has been quiet for a while.` },
  { ask: (task) => `Bagaimana perkembangan "${task}"? Sudah lama tidak ada kabar.` },
);
/** What "Ask how it goes" sends: a plain question of his to the chat. */
export const askText = (task: string): string => SAY().ask(task);

/** Keeps the helpers' state true while one works. */
export function useSilentCheck(managerId: string, workers: readonly WorkerView[] | null, onWorkers: (list: WorkerView[]) => void): void {
  const busy = workingNow(workers).length > 0;
  useEffect(() => (busy ? startVisiblePoll(() => listWorkers(managerId).then((r) => onWorkers(r.workers)), SILENT_POLL_MS) : undefined), [managerId, busy, onWorkers]);
}
