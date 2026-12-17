import { existsSync } from "node:fs";
import { appDir } from "../app.paths.ts";
import { listContacts } from "./peers.contacts.ts";
import { openPeersDb, peersDbPath } from "./peers.db.ts";
import { pollOnce } from "./peers.inbox.ts";
import { hasOpenInvite } from "./peers.invite.ts";
import { syncLinks } from "./peers.link.ts";
import { INBOX_WAIT_MAX_S, RelayError, type PeersCtx } from "./peers.relay.ts";
import { flushOutbox } from "./peers.send.ts";

// The host's side of peers: while this device has a link (or an open invite) it long-polls the relay, flushes the outbox and
// refreshes presence. A device that never used peers does nothing: no file is made, no request is sent.

const IDLE_MS = 30_000;
const POLLED_MS = 1_000;
const DOWN_MS = 60_000;
/** An old server is asked again this often (the owner may update it). */
const UNSUPPORTED_MS = 3_600_000;
const SYNC_EVERY_MS = 600_000;
const NOTICE_KEY = "old-server-notice";

export type TickResult = "idle" | "polled" | "unsupported" | "down";

/** One round: outbox, long poll, and now and then the link list. A relay that is down or too old is a result, never a throw. */
export async function peersTick(ctx: PeersCtx, state: { lastSync: number } = { lastSync: 0 }, waitS = INBOX_WAIT_MAX_S): Promise<TickResult> {
  if (!existsSync(peersDbPath(ctx.dir ?? appDir()))) return "idle";
  const db = openPeersDb(ctx.dir);
  try {
    if (!listContacts(db).length && !hasOpenInvite(db)) return "idle";
    try {
      await flushOutbox(ctx, db);
      if (Date.now() - state.lastSync > SYNC_EVERY_MS) {
        await syncLinks(ctx, db);
        state.lastSync = Date.now();
      }
      await pollOnce(ctx, db, waitS);
      db.query("DELETE FROM meta WHERE key = ?").run(NOTICE_KEY); // the relay answers: a later old server is news again
      return "polled";
    } catch (err) {
      if (!(err instanceof RelayError)) throw err;
      if (err.kind === "unsupported") {
        const told = db.query("SELECT 1 FROM meta WHERE key = ?").get(NOTICE_KEY);
        if (!told) {
          db.query("INSERT INTO meta (key, value) VALUES (?, ?)").run(NOTICE_KEY, String(Date.now()));
          ctx.log?.("peers: the feedback server is too old for manager chat (needs 0.6.0 or newer); messages wait on this device until it is updated");
        }
        return "unsupported";
      }
      return "down";
    }
  } finally {
    db.close();
  }
}

const DELAY: Record<TickResult, number> = { idle: IDLE_MS, polled: POLLED_MS, unsupported: UNSUPPORTED_MS, down: DOWN_MS };

/** Runs the peers loop inside the host. Never throws; `dispose` stops it and cuts a poll in flight. */
export function startPeers(d: PeersCtx): { dispose(): void } {
  const stop = new AbortController();
  const ctx: PeersCtx = { ...d, signal: stop.signal };
  const state = { lastSync: 0 };
  const sleep = (ms: number) => new Promise<void>((r) => { const t = setTimeout(r, ms); t.unref(); stop.signal.addEventListener("abort", () => { clearTimeout(t); r(); }, { once: true }); });
  void (async () => {
    while (!stop.signal.aborted) {
      let result: TickResult = "down";
      try {
        result = await peersTick(ctx, state);
      } catch (err) {
        if (!stop.signal.aborted) ctx.log?.(`peers: round failed: ${(err as Error).message}`);
      }
      await sleep(DELAY[result]);
    }
  })();
  return { dispose: () => stop.abort() };
}

/** `inner` and the peers loop as one thing to dispose: how the host starts peers next to feedback with one changed line. */
export function withPeers(inner: { dispose(): void }, d: PeersCtx): { dispose(): void } {
  const peers = startPeers(d);
  return { dispose: () => { inner.dispose(); peers.dispose(); } };
}
