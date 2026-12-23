import { existsSync } from "node:fs";
import { appDir } from "../app.paths.ts";
import { startPeople } from "../people/people.host.ts";
import { listContacts } from "./peers.contacts.ts";
import { openPeersDb, peersDbPath } from "./peers.db.ts";
import { syncDirectories } from "./peers.directory.sync.ts";
import { pollOnce, receiveEarly } from "./peers.inbox.ts";
import { hasOpenInvite } from "./peers.invite.ts";
import { syncLinks } from "./peers.link.ts";
import { sendRosters } from "./peers.mesh.ts";
import { INBOX_WAIT_MAX_S, RelayError } from "./peers.relay.ts";
import { flushOutbox } from "./peers.send.ts";
import { chatTick } from "./peers.wake.ts";
import type { ChatCtx } from "./peers.chat.types.ts";

// The host's side of peers: while this device has a link (or an open invite) it long-polls the relay, flushes the outbox and
// refreshes presence. A device that never used peers does nothing: no file is made, no request is sent.

/** With nobody linked: how soon a code made or entered on the page is noticed. */
const IDLE_MS = 5_000;
const POLLED_MS = 1_000;
const DOWN_MS = 60_000;
/** An old server is asked again this often (the owner may update it). */
const UNSUPPORTED_MS = 3_600_000;
const SYNC_EVERY_MS = 600_000;
const NOTICE_KEY = "old-server-notice";
const LOCAL_MS = 2_000;

/** One round of chat work (answers, wakes) over the local database; skipped when peers was never used here. Never throws. */
export async function localChat(ctx: ChatCtx): Promise<void> {
  if (ctx.signal?.aborted || !existsSync(peersDbPath(ctx.dir ?? appDir()))) return;
  const db = openPeersDb(ctx.dir);
  try {
    await receiveEarly(ctx, db);
    await chatTick(ctx, db);
    await syncDirectories(ctx, db); // here and not only after a poll: that one may wait long, and an Accept should show managers now
  } catch (err) {
    ctx.log?.(`peers: chat round failed: ${(err as Error).message}`);
  } finally {
    db.close();
  }
}

export type TickResult = "idle" | "polled" | "unsupported" | "down";

/** One round: outbox, long poll, and now and then the link list. A relay that is down or too old is a result, never a throw. */
export async function peersTick(ctx: ChatCtx, state: { lastSync: number } = { lastSync: 0 }, waitS = INBOX_WAIT_MAX_S): Promise<TickResult> {
  if (!existsSync(peersDbPath(ctx.dir ?? appDir()))) return "idle";
  const db = openPeersDb(ctx.dir);
  try {
    if (!listContacts(db).length && !hasOpenInvite(db)) return await chatTick(ctx, db), "idle";
    try {
      await flushOutbox(ctx, db);
      if (Date.now() - state.lastSync > SYNC_EVERY_MS) {
        await syncLinks(ctx, db);
        await sendRosters(ctx, db); // own devices tell each other which own devices they know (peers.mesh.ts)
        state.lastSync = Date.now();
      }
      if ((await pollOnce(ctx, db, waitS)).received === 0) ctx.people?.polled(); // nothing waits any more
      await chatTick(ctx, db); // calls and directory requests are answered here, by the host, before any model is woken
      await syncDirectories(ctx, db);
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
export function startPeers(d: ChatCtx): { dispose(): void } {
  const stop = new AbortController();
  const people = startPeople({ dir: d.dir, url: d.url, fetch: d.fetch, log: d.log, signal: stop.signal }); // sends by its own loop, receives from this inbox
  stop.signal.addEventListener("abort", () => people.dispose(), { once: true });
  const ctx: ChatCtx = { ...d, signal: stop.signal, people };
  // Messages between managers of this device need no relay: their work is picked up here, often, while the relay loop sleeps.
  const local = setInterval(() => void localChat(ctx), LOCAL_MS);
  local.unref();
  stop.signal.addEventListener("abort", () => clearInterval(local), { once: true });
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
export function withPeers(inner: { dispose(): void }, d: ChatCtx): { dispose(): void } {
  const peers = startPeers(d);
  return { dispose: () => { inner.dispose(); peers.dispose(); } };
}
