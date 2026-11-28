import type { WorkerView } from "../../host/workers.types.ts";
import { call } from "./managers.client.ts";

export type WorkerOutcome = "stopped" | "paused" | "stopping" | "resumed" | "refused" | "error";
export interface WorkerResult { taskId: string; outcome: WorkerOutcome; reason?: string }
export type WorkerVerb = "stop" | "pause" | "resume";

const base = (id: string) => `/api/managers/${encodeURIComponent(id)}/workers`;

/** The manager's background workers with their live state. */
export const listWorkers = (id: string) => call<{ workers: WorkerView[] }>("GET", base(id));

/** Stop, pause or resume one worker; `force` overrides the unsafe-to-stop guard. */
export const workerAction = (id: string, taskId: string, verb: WorkerVerb, force?: boolean) =>
  call<{ results: WorkerResult[] }>("POST", `${base(id)}/${encodeURIComponent(taskId)}/${verb}`, force ? { force } : {});

/** Stops every running worker; unsafe ones are refused unless `force`. */
export const stopAllWorkers = (id: string, force?: boolean) =>
  call<{ results: WorkerResult[] }>("POST", `${base(id)}/stop-all`, { confirm: true, ...(force ? { force } : {}) });

/** Text for a failed worker call: 501 means the manager runs in a terminal, so the host cannot control its workers. */
export function workerErrorText(err: unknown): string {
  const status = (err as { status?: number }).status;
  if (status === 501) return "This manager runs in a terminal; stop workers there.";
  return (err as Error).message;
}
