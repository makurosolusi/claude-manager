import { HostCallError, hostCall, pingHost } from "./host.client.ts";
import type { HostResult, ManagerRecord } from "./host.types.ts";
import { readBeats, validBeatId, workerHealth } from "../policy/heartbeat.ts";

// Which chats a host restart would cut now, so `host restart` and `install`/`update` can refuse (or defer) instead of
// killing working chats and their workers. The host answers (`busy` verb); an older host without the verb is judged
// from its list and the workers' heartbeats.

export type BusyChat = HostResult<"busy">["chats"][number];

const PROBE_TIMEOUT_MS = 1000;
const NOT_SERVED = 501;
const BAD_REQUEST = 400;
/** An older host answers a verb it does not know with 400 `unknown verb "busy"` (host.socket.ts), a newer one may 501. */
const unknownVerb = (err: unknown) => err instanceof HostCallError && (err.status === NOT_SERVED || (err.status === BAD_REQUEST && /unknown verb/.test(err.message)));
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
export async function busyChats(now = Date.now(), call: typeof hostCall = hostCall, ping: typeof pingHost = pingHost): Promise<BusyChat[]> {
  if (!(await ping({ timeoutMs: PROBE_TIMEOUT_MS }))) return [];
  try {
    return (await call<HostResult<"busy">>({ verb: "busy", args: {} })).chats;
  } catch (err) {
    if (!unknownVerb(err)) throw new Error(`asking the host which chats are busy failed: ${(err as Error).message}`, { cause: err });
  }
  const { managers } = await call<{ managers: ManagerRecord[] }>({ verb: "list", args: {} });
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

/**
 * Whether install/update may restart the host now: null = go, else the deferral message. A check that fails defers
 * (the safe side): a restart would kill whatever runs.
 */
export async function restartDeferral(force: boolean, check: () => Promise<BusyChat[]> = busyChats): Promise<string | null> {
  if (force) return null;
  const tail = "run claude-manager host restart when they finish, or --force";
  try {
    const busy = await check();
    return busy.length ? `host restart deferred: ${busyText(busy)}; ${tail}` : null;
  } catch (err) {
    return `host restart deferred: could not tell which chats are busy (${(err as Error).message}); ${tail}`;
  }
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
