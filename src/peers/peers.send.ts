import type { Database } from "bun:sqlite";
import { CliError } from "../cli.error.ts";
import { getContact } from "./peers.contacts.ts";
import { base32, seal } from "./peers.crypto.ts";
import { ensureIdentity } from "./peers.identity.ts";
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
 */
export async function sendTo(ctx: PeersCtx, db: Database, to: string, plaintext: string, id = base32(crypto.getRandomValues(new Uint8Array(16)))): Promise<"sent" | "queued"> {
  const c = getContact(db, to);
  if (!c) throw new CliError(`device ${to} is not linked to you`, 1, "not_found");
  if (c.blocked) throw new CliError(`device ${c.name} is blocked: unblock it first`, 1, "conflict");
  const me = await ensureIdentity(ctxDir(ctx));
  const env = await seal(me, to, c.boxPub, id, plaintext);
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

/** Retries the outbox once: what the relay takes (or refuses for good) leaves it, expired messages go, the rest stays. Returns how many were delivered. */
export async function flushOutbox(ctx: PeersCtx, db: Database): Promise<number> {
  db.query("DELETE FROM outbox WHERE created_at <= ?").run(Date.now() - OUTBOX_TTL_MS);
  const rows = db.query("SELECT id, envelope FROM outbox ORDER BY created_at LIMIT ?").all(FLUSH_BATCH) as { id: string; envelope: string }[];
  if (!rows.length) return 0;
  const results = await post(ctx, rows.map((r) => JSON.parse(r.envelope) as Envelope));
  let sent = 0;
  for (const r of results) {
    if (r.ok) sent++;
    if (r.ok || NEVER.has(r.error ?? "")) db.query("DELETE FROM outbox WHERE id = ?").run(r.id);
    else db.query("UPDATE outbox SET tries = tries + 1 WHERE id = ?").run(r.id);
  }
  return sent;
}
