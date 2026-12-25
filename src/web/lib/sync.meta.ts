import { useEffect, useState } from "react";
import type { DashboardMeta, SyncMeta } from "../../server/dashboard.types.ts";
import type { Versions } from "../../server/topics.ts";
import { DATA_STEP, forgetReads, getJson, knownTopics, noteTopics, topicsDiffer } from "@/lib/api.client.ts";
import { serverLang } from "@/lib/lang.use.ts";
import type { ManagersSocket } from "@/lib/managers.socket.ts";
import { startVisiblePoll, type PollDoc, type PollTimers } from "@/lib/poll.visible.ts";
import { useManagersSocket } from "@/lib/use.managers.ts";

/** Endpoint polled for sync status and tier config. */
export const META_PATH = "/api/meta";
/** Poll period until the first `/api/meta` response tells us the server's `interval_ms`. */
export const META_POLL_FALLBACK_MS = 5_000;
/** Poll period while the socket is up and the server sends topics: a change arrives as a `changed` frame. */
export const META_LIVE_POLL_MS = 30_000;
/** Everything is read again this often, in case a change had no topic. */
export const SAFETY_REFRESH_MS = 5 * 60_000;

export interface SyncMetaState {
  meta: DashboardMeta | undefined;
  error: Error | undefined;
  /** Starts at 0; up by `DATA_STEP` each time the server's data may have changed since the first response. */
  dataVersion: number;
}

/** Tracks `changed_at` across polls; the first observation sets the baseline without bumping. */
export interface VersionTracker {
  seen: boolean;
  changedAt: string | null;
  version: number;
}

/** Next tracker state after a poll returned `changedAt`. */
export function trackVersion(t: VersionTracker, changedAt: string | null): VersionTracker {
  if (!t.seen) return { seen: true, changedAt, version: t.version };
  return changedAt === t.changedAt ? t : { seen: true, changedAt, version: t.version + 1 };
}

/** Meta for the System card with a failed poll folded into `error`, so it shows "Sync failed" even before the first success. */
export function withPollError(meta: SyncMeta | undefined, error: Error | undefined): SyncMeta | undefined {
  if (!error) return meta;
  return { synced_at: null, changed_at: null, warnings: [], interval_ms: META_POLL_FALLBACK_MS, ...meta, error: error.message };
}

/** Error from a failed poll, guaranteed to name the endpoint (fetch network errors don't). */
function pollError(err: unknown): Error {
  if (err instanceof Error && err.message.startsWith(`GET ${META_PATH}`)) return err;
  return new Error(`GET ${META_PATH} failed: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
}

let pollNow: (() => void) | null = null;
/** Re-polls `/api/meta` now (the footer's "Check again"); a no-op while no `useSyncMeta` is mounted. */
export const refreshMeta = (): void => pollNow?.();

/**
 * Polls `/api/meta` and moves `dataVersion` when data may have changed. A server with topics also tells the socket, and
 * the poll slows down while that is up; an older server is polled every `interval_ms` as before.
 */
export function startSync(
  socket: Pick<ManagersSocket, "on" | "up">,
  publish: (update: (s: SyncMetaState) => SyncMetaState) => void,
  env: { doc?: PollDoc; timers?: PollTimers; now?: () => number } = {},
): { pollNow(): void; stop(): void } {
  const doc = env.doc ?? document;
  const now = env.now ?? Date.now;
  const ctrl = new AbortController();
  let tracker: VersionTracker = { seen: false, changedAt: null, version: 0 };
  let interval = META_POLL_FALLBACK_MS;
  let ticks = 0;
  let asked = 0;
  let applied = 0;
  let dropped = false;
  let reconnected = false;
  let fullAt = now();

  const poll = async () => {
    const mine = ++asked;
    try {
      const meta = await getJson<DashboardMeta & { topics?: Versions }>(META_PATH, {}, ctrl.signal);
      if (mine < applied) return; // a later request already answered
      applied = mine;
      const before = tracker.version;
      tracker = trackVersion(tracker, meta.changed_at);
      const published = tracker.version !== before;
      const moved = noteTopics(meta.topics);
      const all = reconnected || (!!meta.topics && now() - fullAt >= SAFETY_REFRESH_MS);
      // `changed_at` moving with no counter means something changed that has no topic.
      if (all || (published && !moved)) forgetReads();
      if (all) {
        reconnected = false;
        fullAt = now();
      }
      if (published || moved || all) ticks++;
      interval = meta.interval_ms > 0 ? meta.interval_ms : META_POLL_FALLBACK_MS;
      serverLang(meta.lang);
      const dataVersion = ticks * DATA_STEP;
      publish(() => ({ meta: { ...meta, received_at: now() }, error: undefined, dataVersion }));
    } catch (err) {
      if (ctrl.signal.aborted) return; // unmounted; nothing to report
      // Keep the last good meta so the header still shows when we last synced.
      publish((s) => ({ ...s, error: pollError(err) }));
    }
  };

  const period = () => (socket.up && knownTopics() ? META_LIVE_POLL_MS : interval);
  // No polling in a hidden tab; one refresh on return.
  const schedule = () => startVisiblePoll(poll, period, doc, env.timers);
  const pollIfVisible = () => {
    if (doc.visibilityState === "visible") void poll();
  };
  void poll();
  let stopPoll = schedule();
  const offs = [
    socket.on("changed", (frame: Versions) => {
      if (topicsDiffer(knownTopics(), frame)) pollIfVisible();
    }),
    socket.on("connection", ({ up }: { up: boolean }) => {
      if (!up) dropped = true;
      else if (dropped) reconnected = true;
      // The wait already under way was chosen for the other state.
      stopPoll();
      stopPoll = schedule();
      if (reconnected) pollIfVisible();
    }),
  ];

  return {
    pollNow: () => void poll(),
    stop() {
      ctrl.abort();
      stopPoll();
      for (const off of offs) off();
    },
  };
}

/** The latest meta, the last poll error, and `dataVersion` for `useApi` ticks. */
export function useSyncMeta(): SyncMetaState {
  const socket = useManagersSocket();
  const [state, setState] = useState<SyncMetaState>({ meta: undefined, error: undefined, dataVersion: 0 });
  useEffect(() => {
    const sync = startSync(socket, setState);
    pollNow = sync.pollNow;
    return () => {
      sync.stop();
      pollNow = null;
    };
  }, [socket]);
  return state;
}
