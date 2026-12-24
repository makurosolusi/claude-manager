import type { Database } from "bun:sqlite";
import { BATCH_MAX, HEARTBEAT_MS, LINE_MAX_BYTES, POLL_MS, type Envelope, type RoleRecord } from "./nodes.types.ts";
import { setCentral, takeNews } from "./nodes.news.ts";
import { readSince, recordSeen } from "./nodes.outbox.ts";

/** Minimum gap between lastSeenAt refreshes of one follower. */
export const TOUCH_MS = 60_000;

export interface FollowIo {
  /** Writes one NDJSON line; throws when the reader is gone (EPIPE). */
  write(line: string): void;
  /** Lines the follower sends back, e.g. `{"ack":12}` or `{"central":true}`; ending means the reader left. */
  stdin: AsyncIterable<string>;
  now(): number;
  sleep(ms: number): Promise<void>;
}

export interface FollowOpts { since: number; instance?: string; principalId?: string; role: RoleRecord | null }

/** One line for `env`, halving the batch until it fits LINE_MAX_BYTES; returns the line and how many items it holds. */
function fit(db: Database, env: Envelope): { line: string; used: number } {
  let items = env.items;
  for (;;) {
    const line = JSON.stringify({ ...env, items });
    if (Buffer.byteLength(line) <= LINE_MAX_BYTES || items.length <= 1) return { line, used: items.length };
    items = items.slice(0, Math.ceil(items.length / 2));
  }
}

/** The `outbox --follow` loop: catch up in batches, then poll, heartbeat when quiet, take acks on stdin, stop on EOF or EPIPE. */
export async function follow(db: Database, o: FollowOpts, io: FollowIo): Promise<void> {
  // A principal that role.json does not list is read anonymously: it gets the stream but no ack bookkeeping.
  const principalId = o.principalId && o.role?.principals.some((p) => p.id === o.principalId) ? o.principalId : undefined;
  let stop!: () => void;
  const stopped = new Promise<void>((r) => (stop = r));
  let done = false;
  let lastTouch = io.now();
  if (principalId) recordSeen(db, principalId, 0, lastTouch);

  // What the principal has confirmed on this stream (nothing after a reset), whether it ever said `central`, and its last boolean:
  // only a Central that speaks bundles, so only then are confirmed rows taken.
  let acked = o.since;
  let saidCentral = false;
  let speaks = false;
  const reader = (async () => {
    for await (const raw of io.stdin) {
      if (done) break;
      let ack: unknown;
      let central: unknown;
      try {
        ({ ack, central } = JSON.parse(raw) as { ack?: unknown; central?: unknown });
      } catch {
        continue; // not JSON: a follower may print anything; only {"ack":n} and {"central":…} lines count
      }
      if (principalId && (typeof central === "boolean" || central === null)) {
        saidCentral = true;
        if (central !== null) setCentral(db, principalId, (speaks = central)); // null: still starting, the last word stands
        if (speaks) takeNews(db, acked); // covers earlier acks, also one lost with the previous stream
      }
      if (principalId && Number.isInteger(ack) && (ack as number) >= 0) {
        acked = ack as number;
        if (speaks) takeNews(db, acked);
        else if (!saidCentral) setCentral(db, principalId, false); // an older principal: it never speaks for this node
        const t = io.now();
        const touch = t - lastTouch >= TOUCH_MS;
        recordSeen(db, principalId, ack as number, t, touch);
        if (touch) lastTouch = t;
      }
    }
    done = true;
    stop();
  })();

  let since = o.since;
  let instance = o.instance;
  let lastWrite = 0;
  try {
    while (!done) {
      let env = readSince(db, { since, instance, limit: BATCH_MAX }, io.now());
      instance = undefined;
      if (env.reset) since = acked = 0;
      const quiet = env.items.length === 0;
      if (quiet && io.now() - lastWrite < HEARTBEAT_MS) {
        await Promise.race([io.sleep(POLL_MS), stopped]);
        continue;
      }
      const { line, used } = fit(db, env);
      io.write(`${line}\n`);
      lastWrite = io.now();
      if (!quiet) {
        since = env.items[used - 1]!.rowid;
        continue; // more may be waiting: catch up before sleeping
      }
      await Promise.race([io.sleep(POLL_MS), stopped]);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EPIPE") throw err;
  } finally {
    done = true;
    stop();
  }
  await Promise.race([reader, Promise.resolve()]); // a reader stuck on an open stdin must not hold the exit
}
