import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { listContacts, type Contact } from "../peers/peers.contacts.ts";
import { openPeersDb, peersDbPath } from "../peers/peers.db.ts";
import { ensureIdentity } from "../peers/peers.identity.ts";
import { ctxDir, RelayError } from "../peers/peers.relay.ts";
import type { Envelope } from "../peers/peers.types.ts";
import { compactDb, forgetKeys, openPeopleDb } from "./people.db.ts";
import type { FreeBytes } from "./people.files.ts";
import { prunePeople } from "./people.prune.ts";
import { queueReports, REPORT_IDLE_MS, newReceiveMemory, resumeReceiving, takeEnvelope, waitsForSpace } from "./people.receive.ts";
import { newSendState, sendRound, type SendCtx } from "./people.send.ts";
import { noteName, storeJoined } from "./people.store.ts";

// The host's side of the people chat. It has its own loop for sending; receiving is called by the managers' inbox (peers.inbox.ts),
// which fetches everything the relay holds for this device. Only the host sends; the dashboard server writes to the database and
// kicks the loop. A device without a linked contact does nothing: no file is made, no request is sent.

/** Also with nobody linked: the first contact gets our keys within seconds. */
const IDLE_MS = 5_000;
const DOWN_MS = 30_000;
/** Receipts of messages that arrive together share one frame. */
const RECEIPT_WAIT_MS = 3_000;
const PRUNE_EVERY_MS = 3_600_000;
/** The inbox is read every 25 s or so while the relay is there. */
const READ_FRESH_MS = 5 * 60_000;
const COMPACT_EVERY_MS = 24 * 3_600_000;
const COMPACT_KEY = "compacted-at";

/** What happened, for notices and open pages: no text, no name. `message`: a new one arrived, in a chat that is `muted` or not. */
export interface PeopleChange { message: boolean; muted: boolean }
export interface PeopleCtx extends SendCtx { onChange?: (c: PeopleChange) => void; free?: FreeBytes }

const listeners = new Set<(c: PeopleChange) => void>();
/** Hears every change; returns the function that stops it. */
export function onPeopleChange(fn: (c: PeopleChange) => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

/** What the managers' inbox calls (ChatCtx.people). */
export interface PeopleInbox {
  /** One `v: 2` envelope of a linked, unblocked contact. Never throws: what can't be taken is logged without content and dropped. */
  receive(c: Contact, env: Envelope): Promise<void>;
  /** This contact joined with the owner's code: shown in their chat like a new message, once per `id`. False when that could not be stored; never throws. */
  joined(c: Contact, id: string): boolean;
  /** The inbox was read once: old keys and messages may be pruned now. */
  polled(): void;
}
export interface People extends PeopleInbox {
  /** One pass: reports, sending until nothing more can go, pruning. Returns the ms until the next one. */
  round(): Promise<number>;
  /** Asks for a pass within `ms`; set by the loop. */
  wake: (ms: number) => void;
}

const isMuted = (db: Database, device: string): boolean => (db.query("SELECT muted FROM chats WHERE device = ?").get(device) as { muted: number } | null)?.muted === 1;
const codeOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export function createPeople(ctx: PeopleCtx): People {
  const dir = ctxDir(ctx), clock = ctx.now ?? Date.now, log = (line: string) => ctx.log?.(line);
  const memory = newReceiveMemory(), sending = newSendState(), resumed = new Set<string>(), unnoted = new Set<string>();
  let readAt: number | null = null, prunedAt = -Infinity;
  const tell = (c: PeopleChange) => {
    for (const fn of [ctx.onChange, ...(ctx.onChange ? [] : listeners)]) {
      try {
        fn?.(c);
      } catch (err) {
        log(`people chat: a notice failed: ${codeOf(err)}`);
      }
    }
  };
  const received = async (db: Database) => ({ db, me: await ensureIdentity(dir), dir, ...memory, now: clock(), ...(ctx.free ? { free: ctx.free } : {}) });

  async function receive(c: Contact, env: Envelope): Promise<void> {
    try {
      const db = openPeopleDb(dir, log);
      try {
        const got = await takeEnvelope(await received(db), c, env, log);
        noteName(db, c.deviceId, c.name);
        if (got !== "quiet") tell({ message: got === "message", muted: got === "message" && isMuted(db, c.deviceId) });
        people.wake(got === "changed" ? 0 : RECEIPT_WAIT_MS);
      } finally {
        db.close();
      }
    } catch (err) {
      log(`people chat: an envelope was dropped: ${codeOf(err)}`);
    }
  }

  function joined(c: Contact, id: string): boolean {
    try {
      const db = openPeopleDb(dir, log);
      try {
        noteName(db, c.deviceId, c.name);
        if (storeJoined(db, c.deviceId, c.name, clock(), id)) tell({ message: true, muted: isMuted(db, c.deviceId) });
        people.wake(0); // our keys go out now, so they can write at once
        return true;
      } finally {
        db.close();
      }
    } catch (err) {
      if (!unnoted.has(id)) log(`people chat: a join was not noted, tried again: ${codeOf(err)}`); // once, not every round
      unnoted.add(id);
      return false;
    }
  }

  /** Keys and waiting messages of devices that are no contact any more. */
  function forgetUnlinked(db: Database, contacts: readonly Contact[]): void {
    const linked = new Set(contacts.map((c) => c.deviceId));
    const held = db.query("SELECT device FROM own_prekeys UNION SELECT device FROM peer_prekeys UNION SELECT device FROM out").all() as { device: string }[];
    for (const { device } of held) if (!linked.has(device)) forgetKeys(db, device, clock());
  }

  /** Once a day while no file is on its way; a busy database is tried again with the next pruning. */
  function compactDaily(db: Database): void {
    const last = Number((db.query("SELECT value FROM meta WHERE key = ?").get(COMPACT_KEY) as { value: string } | null)?.value ?? 0);
    if (Math.abs(clock() - last) < COMPACT_EVERY_MS || db.query("SELECT 1 FROM files WHERE state = 'moving'").get()) return;
    try {
      compactDb(db);
      db.query("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(COMPACT_KEY, String(clock()));
    } catch (err) {
      log(`people chat: the database was not compacted: ${codeOf(err)}`);
    }
  }

  async function round(): Promise<number> {
    if (!existsSync(peersDbPath(dir))) return IDLE_MS;
    const peers = openPeersDb(dir);
    const contactsNow = () => listContacts(peers);
    let db: Database | undefined;
    try {
      if (!contactsNow().length && !existsSync(`${dir}/people-chat/chat.db`)) return IDLE_MS;
      db = openPeopleDb(dir, log);
      forgetUnlinked(db, contactsNow());
      let waiting = false;
      for (let more = true; more && !ctx.signal?.aborted; ) {
        const contacts = contactsNow().filter((c) => c.state === "active" && !c.blocked); // read anew: one may be blocked meanwhile
        const r = await received(db);
        for (const c of contacts) {
          const started = !resumed.has(c.deviceId);
          if (!started && !waitsForSpace(db, c.deviceId)) continue;
          resumed.add(c.deviceId);
          if (resumeReceiving(r, c.deviceId, started)) tell({ message: false, muted: false });
        }
        waiting = queueReports(r);
        const sent = await sendRound(ctx, db, contacts, sending);
        if (sent.changed) tell({ message: false, muted: false });
        more = sent.more;
      }
      // The relay refuses a clock that is wrong, so a read inbox a moment ago vouches for ours. Each prune needs its own: a clock that
      // jumps ahead while the relay is away must not make every message and key look old.
      if (readAt !== null && Math.abs(clock() - readAt) < READ_FRESH_MS && Math.abs(clock() - prunedAt) >= PRUNE_EVERY_MS) {
        readAt = null;
        prunedAt = clock();
        if (prunePeople(db, clock(), dir).messages) tell({ message: false, muted: false });
        compactDaily(db);
      }
      return waiting ? Math.min(IDLE_MS, REPORT_IDLE_MS) : IDLE_MS;
    } finally {
      db?.close();
      peers.close();
    }
  }

  const people: People = { receive, joined, round, polled: () => void (readAt = clock()), wake: () => undefined };
  return people;
}

let running: People | null = null;
/** The page stored something: send it now. False when this process runs no people chat (not the host). */
export function kickPeople(): boolean {
  running?.wake(0);
  return running !== null;
}

/** Starts the sending loop inside the host. Never throws; `dispose` stops it. */
export function startPeople(ctx: PeopleCtx): People & { dispose(): void } {
  const people = createPeople(ctx);
  let stopped = false, wakeAt = Infinity, ring: () => void = () => undefined;
  people.wake = (ms) => {
    wakeAt = Math.min(wakeAt, Date.now() + ms);
    ring();
  };
  const sleep = async (ms: number) => {
    const until = Date.now() + ms;
    for (let left = ms; left > 0 && !stopped; left = Math.min(until, wakeAt) - Date.now()) {
      if (Math.min(until, wakeAt) <= Date.now()) break;
      await new Promise<void>((r) => {
        const t = setTimeout(r, Math.min(until, wakeAt) - Date.now());
        t.unref();
        ring = () => (clearTimeout(t), r());
      });
    }
  };
  running = people;
  void (async () => {
    while (!stopped) {
      wakeAt = Infinity;
      let next = DOWN_MS;
      try {
        next = await people.round();
      } catch (err) {
        if (!stopped && !(err instanceof RelayError && err.kind !== "refused")) ctx.log?.(`people chat: round failed: ${codeOf(err)}`);
      }
      await sleep(next);
    }
  })();
  return { ...people, dispose: () => { stopped = true; ring(); if (running === people) running = null; } };
}
