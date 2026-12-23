import { createHash, createHmac } from "node:crypto";
import { b64, base32, unb64 } from "./peers.crypto.ts";

// Invite cryptography. The secret travels in the link only; the relay learns its sha256 (the "verifier"), never the secret.
// Both sealed cards (the inviter's and the joiner's answer) use a key derived from the secret, which the relay cannot compute.

const enc = new TextEncoder();
const dec = new TextDecoder();
export const LINK_PREFIX = "cm-link:";
/** 10 random bytes = 80 bits, Crockford base32 = 16 characters. */
const SECRET_BYTES = 10;
const NONCE_BYTES = 12;
const INVITE_SALT = "cm-invite-v1";

export const newSecret = (): string => base32(crypto.getRandomValues(new Uint8Array(SECRET_BYTES)));
export const newInviteId = (): string => base32(crypto.getRandomValues(new Uint8Array(8)));
export const secretHash = (secret: string): string => createHash("sha256").update(secret).digest("hex");

/** The proof the relay checks on accept: HMAC-SHA256 keyed by the verifier text over `v1|accept|<inviter>|<acceptor>`. Anyone who knows the verifier (the relay) can make it. */
export const acceptProof = (secret: string, inviter: string, acceptor: string): string =>
  createHmac("sha256", secretHash(secret)).update(`v1|accept|${inviter}|${acceptor}`).digest("hex");

/** The text the joiner signs with its Ed25519 key inside its sealed answer. */
export const joinedText = (inviteId: string, inviter: string, joiner: string): string => `v1|joined|${inviteId}|${inviter}|${joiner}`;

/** The `cm-link:<inviter id>-<secret>` inside any text (a whole pasted message), or a bare `<inviter id>-<secret>`, to its parts; null without one. */
export function parseLink(text: string): { inviter: string; secret: string } | null {
  const all = text.toUpperCase();
  const m = /CM-LINK:\s*([0-9A-Z]{16})-([0-9A-Z]{16})(?![0-9A-Z])/.exec(all) ?? /(?<![0-9A-Z-])([0-9A-Z]{16})-([0-9A-Z]{16})(?![0-9A-Z-])/.exec(all);
  return m?.[1] && m[2] ? { inviter: m[1], secret: m[2] } : null;
}

async function cardKey(secret: string, inviter: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", enc.encode(secret), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: enc.encode(INVITE_SALT), info: enc.encode(inviter) }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

/** Encrypts `value` under the secret-derived key; `aad` ties it to what it is for (who invited, who joined). Result: "<nonce>.<ciphertext>" in base64. */
export async function sealCard(secret: string, inviter: string, aad: string, value: unknown): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: enc.encode(aad) }, await cardKey(secret, inviter), enc.encode(JSON.stringify(value)));
  return `${b64(iv)}.${b64(ct)}`;
}

/** Decrypts a card made by `sealCard`; throws when the key, the aad or the data differ (not made with this secret). */
export async function openCard(secret: string, inviter: string, aad: string, card: string): Promise<Record<string, unknown>> {
  const [n, ct] = card.split(".");
  if (!n || !ct) throw new Error("card is not in the expected form");
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(n), additionalData: enc.encode(aad) }, await cardKey(secret, inviter), unb64(ct));
  return JSON.parse(dec.decode(pt)) as Record<string, unknown>;
}
