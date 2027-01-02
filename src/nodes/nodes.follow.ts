import type { Database } from "bun:sqlite";
import type { LinkFrame, LinkPeer, OpenLink } from "../messages/messages.apps.ts";
import { queueEars, type EarsFrame } from "../voice/voice.ears.types.ts";
import { BATCH_MAX, HEARTBEAT_MS, LINE_MAX_BYTES, POLL_MS, type Envelope, type RoleRecord } from "./nodes.types.ts";
import { setCentral, takeNews } from "./nodes.news.ts";
import { readSince, recordSeen } from "./nodes.outbox.ts";

/** Minimum gap between lastSeenAt refreshes of one follower. */
export const TOUCH_MS = 60_000;
/** A stdin line longer than this has its `badges` ignored; it has room for the icons of one list and the apps. */
export const BADGES_LINE_MAX_BYTES = 163_840;

export interface FollowIo {
  /** Writes one NDJSON line; throws when the reader is gone (EPIPE). */
  write(line: string): void;
  /** Lines the follower sends back: `{"ack":12}`, `{"central":true}`, `{"took":["<id>"]}` or a LinkFrame; ending means the reader left. */
  stdin: AsyncIterable<string>;
  now(): number;
  sleep(ms: number): Promise<void>;
  /** The host's hub, for a listed principal only; absent = no frames. */
  link?: OpenLink;
}

export interface FollowOpts { since: number; instance?: string; principalId?: string; role: RoleRecord | null }

/**
 * One line for `env`, halving the batch until it fits LINE_MAX_BYTES; returns the line, how many items it holds and
 * whether `frame` went with them (it never costs an item its place: it waits for the next envelope).
 */
function fit(env: Envelope, frame: LinkFrame | undefined): { line: string; used: number; framed: boolean } {
  let items = env.items;
  for (;;) {
    const line = JSON.stringify({ ...env, items });
    if (Buffer.byteLength(line) <= LINE_MAX_BYTES || items.length <= 1) {
      const both = frame && JSON.stringify({ ...env, items, ...frame });
      const framed = both !== undefined && Buffer.byteLength(both) <= LINE_MAX_BYTES;
      return { line: framed ? both! : line, used: items.length, framed };
    }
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

  // The newest frame from the hub that no envelope carried yet, and the ears frames, one for each envelope.
  let frame: LinkFrame | undefined;
  const ears: EarsFrame[] = [];
  let poke: (() => void) | undefined;
  const nap = () => (frame || ears.length ? Promise.resolve() : Promise.race([io.sleep(POLL_MS), stopped, new Promise<void>((r) => (poke = r))]));
  let peer: LinkPeer | undefined;

  // Whether this principal ever said `central`: an ack without it comes from an older one.
  let saidCentral = false;
  const reader = (async () => {
    for await (const raw of io.stdin) {
      if (done) break;
      if (raw.length > LINE_MAX_BYTES) continue;
      let ack: unknown;
      let central: unknown;
      let took: unknown;
      let watch: unknown;
      let badges: unknown;
      let heard: unknown;
      try {
        ({ ack, central, took, watch, badges, ears: heard } = JSON.parse(raw) as { ack?: unknown; central?: unknown; took?: unknown; watch?: unknown; badges?: unknown; ears?: unknown });
      } catch {
        continue; // not JSON: a follower may print anything; only the keys above count
      }
      if (badges !== undefined && Buffer.byteLength(raw) > BADGES_LINE_MAX_BYTES) badges = undefined;
      if (watch !== undefined || badges !== undefined || heard !== undefined) {
        // A failing hub must not stop the acks, and this end prints nothing but envelopes.
        try { peer?.hear({ watch, badges, ...(heard !== undefined && { ears: heard }) }); } catch { /* the frame is dropped; the laptop sends the next */ }
      }
      if (principalId && (typeof central === "boolean" || central === null)) {
        saidCentral = true;
        if (central !== null) setCentral(db, principalId, central); // null: still starting, the last word stands
      }
      if (principalId && Array.isArray(took)) takeNews(db, principalId, took);
      if (principalId && Number.isInteger(ack) && (ack as number) >= 0) {
        if (!saidCentral) setCentral(db, principalId, false); // an older principal: it never speaks for this node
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
    if (principalId) {
      try {
        peer = io.link?.(principalId, (f) => {
          if (f.ears) queueEars(ears, f.ears);
          else if (f.watch === undefined && f.badges === undefined) return;
          else frame = { ...frame, ...(f.watch !== undefined && { watch: f.watch }), ...(f.badges !== undefined && { badges: f.badges }) };
          poke?.();
        });
      } catch { /* no line to the hub: the reports flow without it */ }
    }
    while (!done) {
      let env = readSince(db, { since, instance, limit: BATCH_MAX, reader: principalId }, io.now());
      instance = undefined;
      if (env.reset) since = 0;
      const quiet = env.items.length === 0;
      if (quiet && !frame && !ears.length && io.now() - lastWrite < HEARTBEAT_MS) {
        await nap();
        continue;
      }
      const { line, used, framed } = fit(env, ears[0] ? { ...frame, ears: ears[0] } : frame);
      io.write(`${line}\n`);
      lastWrite = io.now();
      if (framed || quiet) { // one too big even for an empty envelope is dropped
        frame = undefined;
        ears.shift();
      }
      if (!quiet) {
        since = env.items[used - 1]!.rowid;
        continue; // more may be waiting: catch up before sleeping
      }
      await nap();
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EPIPE") throw err;
  } finally {
    done = true;
    stop();
    try { peer?.close(); } catch { /* nothing left to release it with; the process ends */ }
  }
  await Promise.race([reader, Promise.resolve()]); // a reader stuck on an open stdin must not hold the exit
}
