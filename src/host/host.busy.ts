import { HostCallError, hostCall, pingHost } from "./host.client.ts";
import type { HostResult, ManagerRecord } from "./host.types.ts";
import { readBeats, validBeatId, workerHealth } from "../policy/heartbeat.ts";

// Which chats a host restart would cut now, so `host restart` and `install`/`update` can refuse (or defer) instead of
// killing working chats and their workers. The host answers (`busy` verb); an older host without the verb is judged
// from its list and the workers' heartbeats.

export type BusyChat = HostResult<"busy">["chats"][number];

const PROBE_TIMEOUT_MS = 1000;
const NOT_SERVED = 501;
const BUSY_STATUS: ReadonlySet<string> = new Set(["starting", "working", "needs_you"]);
/** `host restart --when-idle` waits at most this long, checking every WHEN_IDLE_POLL_MS. */
export const WHEN_IDLE_MAX_MS = 2 * 3600_000;
export const WHEN_IDLE_POLL_MS = 30_000;

/** Running workers of a manager by its heartbeats (an older host has no `busy` verb). */
function beatWorkers(id: string, now: number): string[] {
  if (!validBeatId(id)) return [];
  return [...readBeats(id).values()].filter((b) => ["working", "waiting-shell", "stalled"].includes(workerHealth(b, now).state)).map((b) => b.type);
}

/** Chats the running host would cut on a restart; [] when no host runs. */
export async function busyChats(now = Date.now()): Promise<BusyChat[]> {
  if (!(await pingHost({ timeoutMs: PROBE_TIMEOUT_MS }))) return [];
  try {
    return (await hostCall<HostResult<"busy">>({ verb: "busy", args: {} })).chats;
  } catch (err) {
    if (!(err instanceof HostCallError && err.status === NOT_SERVED)) throw new Error(`asking the host which chats are busy failed: ${(err as Error).message}`, { cause: err });
  }
  const { managers } = await hostCall<{ managers: ManagerRecord[] }>({ verb: "list", args: {} });
  return managers.flatMap((m) => {
    const workers = m.pid === null ? [] : beatWorkers(m.id, now);
    return m.pid !== null && (BUSY_STATUS.has(m.status) || workers.length > 0) ? [{ id: m.id, name: m.name ?? null, workers }] : [];
  });
}

/** `2 chats are busy: "Fix login" (workers: coder, tester); 7f3a…` */
export function busyText(chats: readonly BusyChat[]): string {
  const one = (c: BusyChat) => `${c.name ? `"${c.name}"` : c.id.slice(0, 8)}${c.workers.length ? ` (workers: ${c.workers.join(", ")})` : ""}`;
  return `${chats.length === 1 ? "1 chat is" : `${chats.length} chats are`} busy: ${chats.map(one).join("; ")}`;
}

/** Waits until no chat is busy (checking every `pollMs`), up to `maxMs`; the chats still busy then ([] = idle). */
export async function waitIdle(check: () => Promise<BusyChat[]> = busyChats, maxMs = WHEN_IDLE_MAX_MS, pollMs = WHEN_IDLE_POLL_MS, sleep = (ms: number) => Bun.sleep(ms)): Promise<BusyChat[]> {
  const deadline = Date.now() + maxMs;
  for (;;) {
    const busy = await check();
    if (busy.length === 0 || Date.now() + pollMs > deadline) return busy;
    await sleep(pollMs);
  }
}
