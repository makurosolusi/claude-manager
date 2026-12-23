import { words } from "../../lang/lang.ts";
import { listWorkers,type WorkerResult } from "@/lib/workers.client.ts";
import type { WorkerView } from "../../host/workers.types.ts";

/** Quiet period before a burst of worker-related events becomes one refetch. */
export const WORKER_REFRESH_MS = 400;
/** Longest a steady event stream can postpone a refetch: the debounce alone would wait for a quiet moment that never comes. */
export const WORKER_REFRESH_MAX_WAIT_MS = 2_000;
/** Appended to an action's result when the refetch after it failed. */
const SAY = words({ failed: "couldn't refresh the list" }, { failed: "daftar tidak bisa diperbarui" });

/** Newest request number per manager: a response applies only while it is still the newest, so an older one never overwrites a newer list. */
const latest = new Map<string, number>();

/** Refetches the worker list into the parent and throws when the host fails; a response that a newer request overtook is dropped. */
export async function fetchWorkers(managerId: string, onWorkers: (list: WorkerView[]) => void, fetchList: typeof listWorkers = listWorkers): Promise<void> {
  const mine = (latest.get(managerId) ?? 0) + 1;
  latest.set(managerId, mine);
  const { workers } = await fetchList(managerId);
  if (latest.get(managerId) === mine) onWorkers(workers);
}

/** `fetchWorkers` that never throws: a host that is down or erroring just leaves the list as it was. */
export async function refreshWorkers(managerId: string, onWorkers: (list: WorkerView[]) => void, fetchList: typeof listWorkers = listWorkers): Promise<void> {
  try {
    await fetchWorkers(managerId, onWorkers, fetchList);
  } catch {
    // Best effort: the next event, action or reload fetches again, and the rail keeps its last state meanwhile.
  }
}

/** Runs an action, then refetches. A failed refetch adds a note to the action's results; only the action itself can throw. */
export async function callThenRefresh(call: () => Promise<{ results: WorkerResult[] }>, managerId: string, onWorkers?: (list: WorkerView[]) => void, fetchList: typeof listWorkers = listWorkers): Promise<{ results: WorkerResult[]; note: string }> {
  const { results } = await call();
  try {
    if (onWorkers) await fetchWorkers(managerId, onWorkers, fetchList);
    return { results, note: "" };
  } catch {
    return { results, note: ` (${SAY().failed})` };
  }
}

/** Debounced `refreshWorkers`: pokes inside the window make one fetch, and one burst waits at most `maxMs` before it fires. */
export function createWorkerSync(managerId: string, onWorkers: (list: WorkerView[]) => void, ms = WORKER_REFRESH_MS, fetchList: typeof listWorkers = listWorkers, maxMs = WORKER_REFRESH_MAX_WAIT_MS) {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let burstStart = 0;
  const cancel = () => { if (timer) clearTimeout(timer); timer = null; };
  const poke = () => {
    const now = Date.now();
    if (!timer) burstStart = now;
    cancel();
    const wait = Math.max(0, Math.min(ms, burstStart + maxMs - now));
    timer = setTimeout(() => { timer = null; void refreshWorkers(managerId, onWorkers, fetchList); }, wait);
  };
  return { poke, cancel };
}
