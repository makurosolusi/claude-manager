import { fail, json } from "./http.ts";
import type { PeerDevice } from "./peers.auth.ts";
import { INVITE_CARD_MAX } from "./peers.config.ts";
import type { PeersCtx } from "./peers.route.ts";
import { addInvite, consumeInvite, openInvites } from "./peers.store.ts";

// Invites: the inviter leaves `secretHash` (sha256 hex of the secret) and a card sealed by the client with a key derived from
// the secret (HKDF, not from secretHash), so the relay cannot read it. The joiner never sends the secret: it sends
// proof = hex HMAC-SHA256(key = the secretHash text, data = `v1|accept|<inviter>|<acceptor>`), bound to both device ids and
// single use. The relay only learns the verifier, so it cannot open the card; a leaked proof cannot be reused by another device.

const SECRET_HASH_RE = /^[0-9a-f]{64}$/;
const PROOF_RE = /^[0-9a-f]{64}$/;

const parse = (body: string): Record<string, unknown> | null => {
  try { return JSON.parse(body) as Record<string, unknown>; } catch { return null; }
};

/** POST /v1/peers/invites `{ secretHash, card }`: opens an invite valid for the invite lifetime (24 h). */
export function createInvite(ctx: PeersCtx, me: PeerDevice, body: string): Response {
  const lim = ctx.cfg.relay;
  const input = parse(body);
  if (!input) return fail(400, "body must be valid JSON");
  const { secretHash, card } = input;
  if (typeof secretHash !== "string" || !SECRET_HASH_RE.test(secretHash)) return fail(400, "secretHash must be the sha256 of the secret, in lowercase hex");
  if (typeof card !== "string" || card.length < 1 || card.length > INVITE_CARD_MAX) return fail(400, `card must be 1-${INVITE_CARD_MAX} characters`);
  if (openInvites(ctx.db, me.id) >= lim.invitesMax) return fail(429, `at most ${lim.invitesMax} open invites`, "too-many-invites");
  const expiresAt = Date.now() + lim.inviteTtlMs;
  addInvite(ctx.db, me.id, secretHash, card, expiresAt);
  return json(200, { expiresAt });
}

/** POST /v1/peers/invites/accept `{ inviter, proof }`: links the caller to the inviter once; an unknown, used or expired invite is one 404 (and counts against the address). */
export function acceptInvite(ctx: PeersCtx, me: PeerDevice, body: string, ipKey: string): Response {
  if (ctx.acceptFails.retryAfterMs(ipKey) > 0) return fail(429, "too many failed attempts, try later", "rate-limited", undefined, { "retry-after": String(Math.max(Math.ceil(ctx.acceptFails.retryAfterMs(ipKey) / 1000), 1)) });
  const input = parse(body);
  const { inviter, proof } = input ?? {};
  if (typeof inviter !== "string" || typeof proof !== "string" || !PROOF_RE.test(proof)) return fail(400, "inviter and proof (64 hex characters) are required");
  const got = inviter === me.id ? null : consumeInvite(ctx.db, inviter, proof, me.id);
  if (!got) {
    ctx.acceptFails.allow(ipKey);
    return fail(404, "this invite is not valid", "invalid-invite");
  }
  return json(200, { device: { id: got.device.id, name: got.device.name, signPub: got.device.signPub, boxPub: got.device.boxPub, boxSig: got.device.boxSig }, card: got.card });
}
