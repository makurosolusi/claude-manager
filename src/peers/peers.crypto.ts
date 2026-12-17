import { ENVELOPE_VERSION, ID_BYTES, KDF_SALT, NONCE_BYTES, type Envelope, type Identity } from "./peers.types.ts";

// E2E primitives over WebCrypto: Ed25519 signatures, X25519 key agreement -> HKDF-SHA256 -> AES-256-GCM.
// Keys are static (no forward secrecy). The relay only ever sees an Envelope.

const enc = new TextEncoder();
const dec = new TextDecoder();
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export const b64 = (b: ArrayBuffer | Uint8Array): string => Buffer.from(b instanceof Uint8Array ? b : new Uint8Array(b)).toString("base64");
export const unb64 = (s: string): Uint8Array<ArrayBuffer> => new Uint8Array(Buffer.from(s, "base64"));

/** Crockford base32 of `bytes` (no padding): device ids and invite secrets. */
export function base32(bytes: Uint8Array): string {
  let bits = 0, acc = 0, out = "";
  for (const byte of bytes) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) { out += CROCKFORD[(acc >>> (bits - 5)) & 31]; bits -= 5; }
    acc &= (1 << bits) - 1;
  }
  return bits ? out + CROCKFORD[(acc << (5 - bits)) & 31] : out;
}

/** The device id of a signing public key (base64 raw): derived, so it cannot be claimed for another key. */
export async function deviceIdOf(signPub: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", unb64(signPub));
  return base32(new Uint8Array(hash).slice(0, ID_BYTES));
}

/** "7K3QABCD…" as "7K3Q-ABCD-…" for people; `canonicalId` undoes it. */
export const showId = (id: string): string => id.match(/.{1,4}/g)?.join("-") ?? id;
export const canonicalId = (s: string): string => s.replace(/[-\s]/g, "").toUpperCase();

export interface RawKeys { signPub: string; signPriv: string; boxPub: string; boxPriv: string }

/** Makes the two key pairs of a new device. */
export async function generateKeys(): Promise<RawKeys> {
  const sign = (await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])) as CryptoKeyPair;
  const box = (await crypto.subtle.generateKey("X25519", true, ["deriveBits"])) as CryptoKeyPair;
  const pub = async (k: CryptoKey) => b64(await crypto.subtle.exportKey("raw", k));
  const priv = async (k: CryptoKey) => b64(await crypto.subtle.exportKey("pkcs8", k));
  return { signPub: await pub(sign.publicKey), signPriv: await priv(sign.privateKey), boxPub: await pub(box.publicKey), boxPriv: await priv(box.privateKey) };
}

export const importSignKey = (priv: string) => crypto.subtle.importKey("pkcs8", unb64(priv), "Ed25519", false, ["sign"]);
export const importBoxKey = (priv: string) => crypto.subtle.importKey("pkcs8", unb64(priv), "X25519", false, ["deriveBits"]);

/** Ed25519 signature (base64) of `data` by this device. */
export async function sign(me: Pick<Identity, "signKey">, data: Uint8Array | string): Promise<string> {
  return b64(await crypto.subtle.sign("Ed25519", me.signKey, typeof data === "string" ? enc.encode(data) : (data as Uint8Array<ArrayBuffer>)));
}

/** True when `sig` is `signPub`'s signature of `data`; false (never throws) for any malformed input. */
export async function verify(signPub: string, data: Uint8Array | string, sig: string): Promise<boolean> {
  try {
    const key = await crypto.subtle.importKey("raw", unb64(signPub), "Ed25519", false, ["verify"]);
    return await crypto.subtle.verify("Ed25519", key, unb64(sig), typeof data === "string" ? enc.encode(data) : (data as Uint8Array<ArrayBuffer>));
  } catch {
    return false; // a bad key or signature is "not valid", which is the answer this function gives
  }
}

/** AES-256-GCM key shared by `me` and the peer: X25519 -> HKDF(salt cm-peer-v1, info = both ids sorted). */
async function messageKey(me: Pick<Identity, "boxKey" | "deviceId">, peerBoxPub: string, peerId: string): Promise<CryptoKey> {
  const pub = await crypto.subtle.importKey("raw", unb64(peerBoxPub), "X25519", false, []);
  const shared = await crypto.subtle.deriveBits({ name: "X25519", public: pub }, me.boxKey, 256);
  const base = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  const info = enc.encode([me.deviceId, peerId].sort().join("|"));
  return crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: enc.encode(KDF_SALT), info }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

const aad = (from: string, to: string, id: string) => enc.encode(`${from}|${to}|${id}`);

/** Encrypts `plaintext` for `to` (whose X25519 key is `toBoxPub`) under message id `id`. */
export async function seal(me: Identity, to: string, toBoxPub: string, id: string, plaintext: string): Promise<Envelope> {
  const n = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
  const key = await messageKey(me, toBoxPub, to);
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv: n, additionalData: aad(me.deviceId, to, id) }, key, enc.encode(plaintext));
  return { v: ENVELOPE_VERSION, id, from: me.deviceId, to, n: b64(n), ct: b64(ct) };
}

/** Decrypts an envelope from the peer whose X25519 key is `fromBoxPub`; throws with the message id when it is not for us, of another version, tampered or from someone else. */
export async function open(me: Identity, fromBoxPub: string, env: Envelope): Promise<string> {
  if (env.v !== ENVELOPE_VERSION) throw new Error(`envelope ${env.id}: unsupported version ${env.v}`);
  if (env.to !== me.deviceId) throw new Error(`envelope ${env.id}: addressed to ${env.to}, not this device`);
  try {
    const key = await messageKey(me, fromBoxPub, env.from);
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(env.n), additionalData: aad(env.from, env.to, env.id) }, key, unb64(env.ct));
    return dec.decode(pt);
  } catch (e) {
    throw new Error(`envelope ${env.id} from ${env.from} failed to decrypt (tampered, wrong sender key or wrong recipient): ${(e as Error).message}`);
  }
}
