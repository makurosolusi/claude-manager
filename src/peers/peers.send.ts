import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { getContact } from "./peers.contacts.ts";
import { base32, seal } from "./peers.crypto.ts";
import { unheardSql } from "./peers.early.ts";
import { ensureIdentity } from "./peers.identity.ts";
import { applyReceipts, dueReceipts, hostSender, markSent, markTold, receiptMsg, setDelivery } from "./peers.receipts.ts";
import { ctxDir, expectOk, relayCall, RelayError, type PeersCtx } from "./peers.relay.ts";
import type { Envelope } from "./peers.types.ts";

// Sending: encrypt, hand to the relay, and when the relay cannot take it (unreachable, an old server, full) keep it in the outbox.

/** The relay keeps a message 14 days; the outbox gives up on the same day count. */
export const OUTBOX_TTL_MS = 14 * 24 * 3600 * 1000;
const FLUSH_BATCH = 20;
/** Relay answers that mean "never" for this message: it is dropped from the outbox instead of retried. */
const NEVER = new Set(["not-linked", "invalid", "too-large"]);

interface SendResult { id: string; ok: boolean; error?: string }

async function post(ctx: PeersCtx, envs: Envelope[]): Promise<SendResult[]> {
  const body = expectOk(await relayCall(ctx, "POST", "/messages", { messages: envs.map(({ id, to, v, n, ct }) => ({ id, to, v, n, ct })) }), "relay send");
  return body.results as SendResult[];
}

const queue = (db: Database, env: Envelope): void =>
  void db.query("INSERT OR IGNORE INTO outbox (id, to_device, envelope, created_at) VALUES (?, ?, ?, ?)").run(env.id, env.to, JSON.stringify(env), Date.now());

/**
 * Encrypts `plaintext` for a trusted, unblocked contact and sends it. "sent": the relay has it; "queued": it waits in the outbox
 * (the relay is unreachable, too old, or full). A message the relay refuses for good ("not-linked") throws.
 * `hold`: not sent now but queued, for a device that has not answered yet (peers.early.ts).
 */
export async function sendTo(ctx: PeersCtx, db: Database, to: string, plaintext: string, id = base32(crypto.getRandomValues(new Uint8Array(16))), hold = false): Promise<"sent" | "queued"> {
  const c = getContact(db, to);
  if (!c) throw new CliError(`device ${to} is not linked to you`, 1, "not_found");
  if (c.blocked) throw new CliError(`device ${c.name} is blocked: unblock it first`, 1, "conflict");
  const me = await ensureIdentity(ctxDir(ctx));
  const env = await seal(me, to, c.boxPub, id, plaintext);
  if (hold) return queue(db, env), "queued";
  try {
    const [r] = await post(ctx, [env]);
    if (r?.ok) return "sent";
    if (r && NEVER.has(r.error ?? "")) throw new CliError(`the relay refused the message to ${c.name}: ${r.error} (link again with an invite)`, 1, "conflict");
  } catch (err) {
    if (!(err instanceof RelayError)) throw err;
    if (err.kind === "refused" && err.status !== 429) throw err;
  }
  queue(db, env);
  return "queued";
}

/**
 * Applies the receipts that arrived and sends the ones this device owes, one "rcpt" message per batch. A relay that is down leaves
 * a batch in the outbox. Receipts the device can never get (blocked, unlinked, refused for good) are dropped with one log line, so
 * they are not retried or logged every round.
 */
export async function exchangeReceipts(ctx: PeersCtx, db: Database): Promise<void> {
  const me = await ensureIdentity(ctxDir(ctx));
  applyReceipts(db, me.deviceId);
  const from = hostSender(me.deviceId);
  for (const [device, batches] of dueReceipts(db, me.deviceId)) {
    for (const [i, items] of batches.entries()) {
      const id = base32(crypto.getRandomValues(new Uint8Array(10)));
      try {
        await sendTo(ctx, db, device, JSON.stringify(receiptMsg(from, id, items)), id);
      } catch (err) {
        if (!(err instanceof CliError)) throw err;
        for (const rest of batches.slice(i)) markTold(db, device, rest);
        ctx.log?.(`peers: receipts to ${device} dropped: ${err.message}`);
        break;
      }
      markTold(db, device, items);
    }
  }
}

/** What waited too long leaves the outbox, and a message of a conversation is marked failed: it is not "Waiting to send" any more. */
function dropExpired(db: Database, now: number): void {
  db.transaction(() => {
    db.query(`UPDATE delivery SET state = 'failed', at = ?1, reason = ?3 WHERE state = 'queued'
      AND EXISTS (SELECT 1 FROM outbox o WHERE o.id = delivery.msg_id AND o.to_device = delivery.to_device AND o.created_at <= ?2)`).run(now, now - OUTBOX_TTL_MS, "not delivered in 14 days");
    db.query("DELETE FROM outbox WHERE created_at <= ?").run(now - OUTBOX_TTL_MS);
  }).immediate();
}

/** Retries the outbox once: what the relay takes (or refuses for good) leaves it, expired messages go, the rest stays. Returns how many were delivered. */
export async function flushOutbox(ctx: PeersCtx, db: Database): Promise<number> {
  await exchangeReceipts(ctx, db);
  dropExpired(db, Date.now());
  // A chat message is also stored in `messages` as ours; the join answer and questions are not, and go out to a device that has not answered yet.
  const { deviceId } = await ensureIdentity(ctxDir(ctx));
  const rows = db.query(`SELECT id, to_device, envelope FROM outbox o
    WHERE NOT (${unheardSql("o.to_device")} AND EXISTS (SELECT 1 FROM messages m WHERE m.from_device = ? AND m.id = o.id)) ORDER BY created_at LIMIT ?`).all(deviceId, FLUSH_BATCH) as { id: string; to_device: string; envelope: string }[];
  if (!rows.length) return 0;
  const results = await post(ctx, rows.map((r) => JSON.parse(r.envelope) as Envelope));
  // The relay answers in the order it was given (one message id may go to several devices, so the id alone can't match them).
  let sent = 0;
  rows.forEach((row, i) => {
    const r = results[i];
    if (!r || r.id !== row.id) return; // no answer for this one: it stays and is tried again
    if (r.ok) {
      sent++;
      markSent(db, row.id, row.to_device);
    }
    if (!r.ok && NEVER.has(r.error ?? "")) setDelivery(db, row.id, row.to_device, "failed", Date.now(), r.error); // never "Waiting to send" forever
    if (r.ok || NEVER.has(r.error ?? "")) db.query("DELETE FROM outbox WHERE id = ? AND to_device = ?").run(row.id, row.to_device);
    else db.query("UPDATE outbox SET tries = tries + 1 WHERE id = ? AND to_device = ?").run(row.id, row.to_device);
  });
  return sent;
}
