import type { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import type { Config } from "./config.ts";
import { fail, json } from "./http.ts";
import { PEER_SEEN_GRANULARITY_MS } from "./peers.config.ts";

// Who is calling the relay: every request carries x-cm-device, x-cm-time (ms) and x-cm-sig, an Ed25519 signature over
// `v1\nMETHOD\npath?query\ntime\nsha256hex(body)`. No password or token exists: the device id is derived from the public key,
// so a device cannot claim another's id. Old or repeated signatures are refused.

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const ID_BYTES = 10;
const KEY_BYTES = 32;
const NAME_MAX = 40;
/** Signatures remembered against replay, at most (oldest dropped first). */
const REPLAY_MAX = 50_000;

export const DEVICE_ID_RE = /^[0-9A-HJKMNP-TV-Z]{16}$/;

export interface PeerDevice { id: string; signPub: string; boxPub: string; name: string; createdAt: number; lastSeen: number }
interface DeviceRow { id: string; sign_pub: string; box_pub: string; name: string; created_at: number; last_seen: number }

const toDevice = (r: DeviceRow): PeerDevice => ({ id: r.id, signPub: r.sign_pub, boxPub: r.box_pub, name: r.name, createdAt: r.created_at, lastSeen: r.last_seen });

/** One device by id, or null. */
export function getDevice(db: Database, id: string): PeerDevice | null {
  const r = db.query("SELECT * FROM peer_device WHERE id = ?").get(id) as DeviceRow | null;
  return r ? toDevice(r) : null;
}

function base32(bytes: Uint8Array): string {
  let bits = 0, acc = 0, out = "";
  for (const byte of bytes) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) { out += CROCKFORD[(acc >>> (bits - 5)) & 31]; bits -= 5; }
    acc &= (1 << bits) - 1;
  }
  return bits ? out + CROCKFORD[(acc << (5 - bits)) & 31] : out;
}

/** The device id of a signing public key (base64 raw): first 10 bytes of its sha256 in Crockford base32, the same rule the client uses. */
export const deviceIdOf = (signPub: string): string => base32(createHash("sha256").update(Buffer.from(signPub, "base64")).digest().subarray(0, ID_BYTES));

/** True for base64 text that decodes to exactly 32 bytes (a raw Ed25519 or X25519 public key). */
const isKey = (s: unknown): s is string => typeof s === "string" && /^[A-Za-z0-9+/]{43}=$/.test(s) && Buffer.from(s, "base64").length === KEY_BYTES;

/** Remembers signatures so the same signed request cannot be sent twice inside the time window. */
export function createReplayGuard(ttlMs: number, now: () => number = Date.now) {
  const seen = new Map<string, number>();
  return {
    /** True the first time `sig` is seen; false for a repeat. */
    first(sig: string): boolean {
      const t = now();
      if (seen.size >= REPLAY_MAX) {
        for (const [k, until] of seen) if (until <= t) seen.delete(k);
        for (const k of seen.keys()) { if (seen.size < REPLAY_MAX) break; seen.delete(k); }
      }
      if ((seen.get(sig) ?? 0) > t) return false;
      seen.set(sig, t + ttlMs);
      return true;
    },
  };
}
export type ReplayGuard = ReturnType<typeof createReplayGuard>;

/** Checks time, signature and replay of a request signed by `signPub`; returns an error response, or null when fine. */
async function checkSigned(req: Request, body: string, signPub: string, cfg: Config, guard: ReplayGuard): Promise<Response | null> {
  const time = req.headers.get("x-cm-time") ?? "";
  const sig = req.headers.get("x-cm-sig") ?? "";
  if (!/^\d{10,16}$/.test(time) || !sig) return fail(401, "missing or malformed signature headers", "bad-signature");
  if (Math.abs(Date.now() - Number(time)) > cfg.relay.skewMs) return fail(401, "request time is too far from the server clock", "stale");
  const url = new URL(req.url);
  const text = `v1\n${req.method}\n${url.pathname}${url.search}\n${time}\n${createHash("sha256").update(body).digest("hex")}`;
  try {
    const key = await crypto.subtle.importKey("raw", Buffer.from(signPub, "base64"), "Ed25519", false, ["verify"]);
    if (!(await crypto.subtle.verify("Ed25519", key, Buffer.from(sig, "base64"), new TextEncoder().encode(text)))) return fail(401, "bad signature", "bad-signature");
  } catch {
    return fail(401, "bad signature", "bad-signature"); // a malformed key or signature is simply "not valid"
  }
  return guard.first(sig) ? null : fail(401, "this request was already seen", "replayed");
}

/** Authenticates a request from a registered device; the device, or an error response (401 `unregistered` tells the client to register). */
export async function authenticate(req: Request, body: string, cfg: Config, db: Database, guard: ReplayGuard): Promise<PeerDevice | Response> {
  const id = req.headers.get("x-cm-device") ?? "";
  const device = DEVICE_ID_RE.test(id) ? getDevice(db, id) : null;
  if (!device) return fail(401, "this device is not registered", "unregistered");
  const bad = await checkSigned(req, body, device.signPub, cfg, guard);
  if (bad) return bad;
  const now = Date.now();
  if (now - device.lastSeen >= PEER_SEEN_GRANULARITY_MS) db.query("UPDATE peer_device SET last_seen = ? WHERE id = ?").run(now, id);
  return device;
}

/** POST /v1/peers/register: the body carries the keys, and the request is signed with the signing key it names, which proves possession. Registering again updates the name and encryption key. */
export async function registerDevice(req: Request, body: string, cfg: Config, db: Database, guard: ReplayGuard): Promise<Response> {
  let input: Record<string, unknown>;
  try { input = JSON.parse(body) as Record<string, unknown>; } catch { return fail(400, "body must be valid JSON"); }
  const { signPub, boxPub, name } = input;
  if (!isKey(signPub) || !isKey(boxPub)) return fail(400, "signPub and boxPub must be base64 of 32 raw bytes");
  if (typeof name !== "string" || name.trim().length < 1 || name.length > NAME_MAX) return fail(400, `name must be 1-${NAME_MAX} characters`);
  const id = deviceIdOf(signPub);
  if (req.headers.get("x-cm-device") !== id) return fail(401, "x-cm-device does not match the key", "bad-signature");
  const bad = await checkSigned(req, body, signPub, cfg, guard);
  if (bad) return bad;
  const now = Date.now();
  db.query(`INSERT INTO peer_device (id, sign_pub, box_pub, name, created_at, last_seen) VALUES (?1, ?2, ?3, ?4, ?5, ?5)
    ON CONFLICT(id) DO UPDATE SET box_pub = excluded.box_pub, name = excluded.name, last_seen = excluded.last_seen`).run(id, signPub, boxPub, name.trim(), now);
  return json(200, { deviceId: id });
}
