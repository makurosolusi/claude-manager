import { HostCallError, hostCall, pingHost } from "./host.client.ts";
import type { HostResult, ManagerRecord } from "./host.types.ts";
import { readBeats, validBeatId, workerHealth } from "../policy/heartbeat.ts";

// Which chats are busy (a turn, worker or background shell). A restart no longer waits on them (the handoff keeps chat
// children running); the list still serves the dashboard and an old host's one-time cut. The host answers (`busy`
// verb); an older host without the verb is judged from its list and the workers' heartbeats.

export type BusyChat = HostResult<"busy">["chats"][number];

const PROBE_TIMEOUT_MS = 1000;
const NOT_SERVED = 501;
const BAD_REQUEST = 400;
/** An older host answers a verb it does not know with 400 `unknown verb "busy"` (host.socket.ts), a newer one may 501. */
const unknownVerb = (err: unknown) => err instanceof HostCallError && (err.status === NOT_SERVED || (err.status === BAD_REQUEST && /unknown verb/.test(err.message)));
const BUSY_STATUS: ReadonlySet<string> = new Set(["starting", "working", "needs_you"]);
/**
 * A terminal (PTY) manager can't be handed over (the host owns its PTY): on a restart it gets at most this long to go
 * quiet, then it is cut and resumed with a note. Chat children are handed over at once.
 */
export const PTY_DRAIN_MAX_MS = 60_000;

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
