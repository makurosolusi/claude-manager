import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { stripInvisible } from "../nodes/nodes.text.ts";
import { ensureIdentity } from "./peers.identity.ts";
import { listContacts } from "./peers.contacts.ts";
import { isUnheard } from "./peers.early.ts";
import { ctxDir, type PeersCtx } from "./peers.relay.ts";
import { keepAttachment, type SendFile } from "./peers.files.ts";
import { setDelivery } from "./peers.receipts.ts";
import { sendTo } from "./peers.send.ts";
import { ANSWER_WAIT_MS, type ChatMsg, type Sender } from "./peers.chat.types.ts";
import { allEntries, deviceOfHandle, humanHandle, managerHandle, osUser, resolveEntry, senderLabel, type Entry } from "./peers.directory.ts";
import { composeMessage, newId, openThread, recordLocal, type Origin, type Thread } from "./peers.thread.ts";
import type { LocalManager } from "./peers.chat.types.ts";
import type { Identity } from "./peers.types.ts";

// What a manager (or the owner) does in chat: send to a device, call, ask for directories, post to a thread. Same-device
// delivery never leaves the machine; other devices get the message through the relay (or the outbox when it is down).

const POLL_MS = 250;

/** The sender record of a local manager. */
export const managerSender = (me: Identity, m: LocalManager): Sender => ({ handle: managerHandle(me.deviceId, m.label), name: m.call || m.name || m.project, user: osUser() });
/** The sender record of this device's owner posting as a person. */
export const humanSender = (me: Identity): Sender => ({ handle: humanHandle(me.deviceId), name: `${me.name} owner`, user: osUser(), human: true });

/** A shell with no manager session (find and call only ask; this sender never writes in a thread and is never "human"). */
export const terminalSender = (me: Identity): Sender => ({ handle: `${me.deviceId}/terminal`, name: "terminal", user: osUser() });

export type Delivery = "local" | "sent" | "queued";

/** One message to one device: stored and routed here when it is this device, else sent (or queued) through the relay. */
export async function sendRaw(ctx: PeersCtx, db: Database, me: Identity, toDevice: string, msg: ChatMsg): Promise<Delivery> {
  if (toDevice === me.deviceId) {
    recordLocal(db, me.deviceId, msg);
    return "local";
  }
  return sendTo(ctx, db, toDevice, JSON.stringify(msg), msg.id, msg.k === "msg" && isUnheard(db, toDevice)); // questions still go: their answer ends the wait
}

const reply = (db: Database, threadId: string, k: "card" | "dir"): ChatMsg | null => {
  const rows = db.query("SELECT body FROM messages WHERE thread_id = ? ORDER BY at").all(threadId) as { body: string }[];
  for (const r of rows) {
    const m = JSON.parse(r.body) as ChatMsg;
    if (m.k === k) return m;
  }
  return null;
};

const waitFor = async <T>(check: () => T | null, waitMs: number, pollMs: number): Promise<T | null> => {
  const end = Date.now() + waitMs;
  for (;;) {
    const got = check();
    if (got || Date.now() >= end) return got;
    await Bun.sleep(pollMs);
  }
};

/** A thread message from `from` (a manager, or a person who may join), delivered to every member's device. `by` marks one the reply desk wrote, or a manager in a message turn. `notes` lists devices it could not reach now. */
export async function postMessage(ctx: PeersCtx, db: Database, threadId: string, from: Sender, text: string, file?: SendFile, by?: Origin): Promise<{ id: string; delivery: Record<string, Delivery>; notes: string[] }> {
  const me = await ensureIdentity(ctxDir(ctx));
  const msg = composeMessage(db, threadId, from, text, file, by);
  if (file) keepAttachment(msg.data, ctxDir(ctx));
  recordLocal(db, me.deviceId, msg);
  const delivery: Record<string, Delivery> = {};
  const notes: string[] = [];
  for (const dev of new Set(msg.members.map(deviceOfHandle))) {
    if (dev === me.deviceId) continue;
    try {
      delivery[dev] = await sendRaw(ctx, db, me, dev, msg);
      setDelivery(db, msg.id, dev, delivery[dev] === "sent" ? "sent" : "queued");
    } catch (err) {
      // Any failure (a refusal, or an unusable stored key) marks the stored message failed for that device, with the reason.
      const reason = err instanceof CliError ? err.message : `could not send: ${err instanceof Error ? err.message : String(err)}`;
      notes.push(`device ${dev}: ${reason}`);
      setDelivery(db, msg.id, dev, "failed", Date.now(), reason);
    }
  }
  return { id: msg.id, delivery, notes };
}

/** Most hits a search returns, newest first. */
export const SEARCH_MAX = 50;
export const SEARCH_QUERY_MAX = 200;
export interface SearchHit { id: string; threadId: string; device: string; at: number; title: string; from: string; text: string }

/** Thread messages whose text holds `q` (any case; `%` and `_` are literal). The text and names are other devices' words: show them as text only. */
export function searchMessages(db: Database, me: string, q: string): SearchHit[] {
  const needle = q.trim().slice(0, SEARCH_QUERY_MAX);
  if (!needle) return [];
  const like = `%${needle.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const rows = db.query(`SELECT m.id, m.thread_id, m.from_device, m.at, m.body, t.title FROM messages m JOIN threads t ON t.id = m.thread_id
    WHERE json_valid(m.body) AND json_extract(m.body, '$.k') = 'msg' AND json_extract(m.body, '$.text') LIKE ? ESCAPE '\\'
    ORDER BY m.at DESC, m.rowid DESC LIMIT ?`).all(like, SEARCH_MAX) as { id: string; thread_id: string; from_device: string; at: number; body: string; title: string | null }[];
  return rows.map((r) => {
    const m = JSON.parse(r.body) as ChatMsg;
    // Who wrote it is this device's own label (stored contact name, device tag, verified handle), never the name the sender chose.
    const from = senderLabel(db, me, r.from_device, String(m.from?.handle ?? ""), m.from?.human === true);
    return { id: r.id, threadId: r.thread_id, device: r.from_device, at: r.at, title: r.title ?? "", from, text: stripInvisible(String(m.text ?? "")) };
  });
}

/** Opens a thread with the managers `specs` name and sends the first message. */
export async function openAndSend(ctx: PeersCtx, db: Database, managers: readonly LocalManager[], from: Sender, specs: readonly string[], text: string, title: string): Promise<{ thread: Thread; id: string; notes: string[] }> {
  const me = await ensureIdentity(ctxDir(ctx));
  const all = allEntries(db, me, managers);
  const targets = specs.map((s) => resolveEntry(all, s, from.handle).handle);
  const thread = openThread(db, from.handle, targets, title);
  const sent = await postMessage(ctx, db, thread.id, from, text);
  return { thread, id: sent.id, notes: sent.notes };
}

/** "Calls" a manager: the other device's host answers with its identity card, without waking the model. Null when nobody answered in time. */
export async function callPeer(ctx: PeersCtx, db: Database, managers: readonly LocalManager[], from: Sender, spec: string, waitMs = ANSWER_WAIT_MS, pollMs = POLL_MS): Promise<{ target: Entry; card: Record<string, unknown> | null }> {
  const me = await ensureIdentity(ctxDir(ctx));
  const target = resolveEntry(allEntries(db, me, managers), spec, from.handle);
  const id = newId();
  await sendRaw(ctx, db, me, target.deviceId, { v: 1, k: "call", id, thread: id, members: [from.handle], from, to: target.handle });
  const got = await waitFor(() => reply(db, id, "card"), waitMs, pollMs);
  return { target, card: (got?.data as Record<string, unknown> | undefined) ?? null };
}

/** Asks every linked device (or `only`) for its directory and waits for the answers; returns the devices that did not answer in time. */
export async function refreshDirectories(ctx: PeersCtx, db: Database, from: Sender, waitMs = ANSWER_WAIT_MS, pollMs = POLL_MS): Promise<string[]> {
  const me = await ensureIdentity(ctxDir(ctx));
  const start = Date.now();
  const asked: string[] = [];
  for (const c of listContacts(db)) {
    if (c.blocked || c.state !== "active") continue; // a pending friend's answer would be dropped
    const id = newId();
    try {
      await sendRaw(ctx, db, me, c.deviceId, { v: 1, k: "dir?", id, thread: id, members: [from.handle], from });
      asked.push(c.deviceId);
    } catch (err) {
      if (!(err instanceof CliError)) throw err; // a device that cannot be asked keeps its old directory
    }
  }
  const pending = () => asked.filter((d) => ((db.query("SELECT last_seen FROM contacts WHERE device_id = ?").get(d) as { last_seen: number | null } | null)?.last_seen ?? 0) < start);
  await waitFor(() => (pending().length ? null : true), waitMs, pollMs);
  return pending();
}
