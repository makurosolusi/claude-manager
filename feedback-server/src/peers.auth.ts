import type { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import type { Config } from "./config.ts";
import { fail, json } from "./http.ts";
import { PEER_SEEN_GRANULARITY_MS } from "./peers.config.ts";

// Who is calling the relay: every request carries x-cm-device, x-cm-time (ms) and x-cm-sig, an Ed25519 signature (canonical
// base64 of exactly 64 bytes) over `v1\nMETHOD\npath?query\ntime\nsha256hex(body)`. No password or token exists: the device
// id is derived from the public key, so a device cannot claim another's id. Old or repeated signatures are refused.
//
// SHARED FORMATS (the T3 client must follow these exactly):
//  - Device id: Crockford base32 of the first 10 bytes of sha256(raw signing public key), 16 characters.
//  - Box binding (register `boxSig`, returned as `boxSig` by /links, /devices and invite accept): the device signs, with its
//    Ed25519 key, the UTF-8 text `v1|<deviceId>|<boxPub base64 as sent>`. A peer MUST verify it with the device's signPub
//    (and check deviceIdOf(signPub) == id) before encrypting to boxPub, so a relay cannot swap encryption keys.
//  - Invite proof (see peers.invite.route.ts): HMAC-SHA256 keyed by the invite's secretHash text, over `v1|accept|<inviter>|<acceptor>`, hex.
//  - 401 never says whether a device id exists: unknown device and bad signature are both `unauthorized`. A client that gets it
//    registers (idempotent) and retries once.

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const ID_BYTES = 10;
const KEY_BYTES = 32;
const SIG_BYTES = 64;
const NAME_MAX = 40;

export const DEVICE_ID_RE = /^[0-9A-HJKMNP-TV-Z]{16}$/;
/** The exact text a device signs to bind its encryption key to its identity. */
export const boxBindingText = (id: string, boxPub: string): string => `v1|${id}|${boxPub}`;

export interface PeerDevice { id: string; signPub: string; boxPub: string; boxSig: string; name: string; createdAt: number; lastSeen: number }
interface DeviceRow { id: string; sign_pub: string; box_pub: string; box_sig: string; name: string; created_at: number; last_seen: number }

const toDevice = (r: DeviceRow): PeerDevice => ({ id: r.id, signPub: r.sign_pub, boxPub: r.box_pub, boxSig: r.box_sig, name: r.name, createdAt: r.created_at, lastSeen: r.last_seen });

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

/** Decodes canonical base64 of exactly `len` bytes; null for anything else (missing padding, stray characters, other lengths). */
const strictB64 = (s: unknown, len: number): Buffer | null => {
  if (typeof s !== "string") return null;
  const b = Buffer.from(s, "base64");
  return b.length === len && b.toString("base64") === s ? b : null;
};
const isKey = (s: unknown): s is string => strictB64(s, KEY_BYTES) !== null;

/**
 * Remembers signatures (by their 64 decoded bytes) so a signed request cannot be sent twice inside the time window.
 * Never evicts a live entry: when a device's quota or the whole cache is full of live entries, new requests are refused
 * (`full`), because dropping an entry would let that request be replayed within its window.
 */
export function createReplayGuard(ttlMs: number, perDeviceMax: number, globalMax: number, now: () => number = Date.now) {
  const seen = new Map<string, number>();
  const perDevice = new Map<string, number>();
  const sweep = (t: number) => {
    for (const [k, until] of seen) {
      if (until > t) continue;
      seen.delete(k);
      const dev = k.slice(0, k.indexOf(":"));
      const n = (perDevice.get(dev) ?? 1) - 1;
      if (n <= 0) perDevice.delete(dev); else perDevice.set(dev, n);
    }
  };
  return {
    /** `ok` the first time; `replayed` for a repeat; `full` when there is no room to remember it (the request must be refused). */
    check(device: string, sig: Buffer): "ok" | "replayed" | "full" | "device-full" {
      const t = now();
      const key = `${device}:${sig.toString("hex")}`;
      if ((seen.get(key) ?? 0) > t) return "replayed";
      if (seen.size >= globalMax || (perDevice.get(device) ?? 0) >= perDeviceMax) sweep(t);
      // A device over its own share is refused alone (429); only a cache truly full of other devices' entries refuses everyone (503).
      if ((perDevice.get(device) ?? 0) >= perDeviceMax) return "device-full";
      if (seen.size >= globalMax) return "full";
      if (seen.has(key)) perDevice.set(device, (perDevice.get(device) ?? 1) - 1); // an expired entry being reused
      seen.set(key, t + ttlMs);
      perDevice.set(device, (perDevice.get(device) ?? 0) + 1);
      return "ok";
    },
    size: () => seen.size,
  };
}
export type ReplayGuard = ReturnType<typeof createReplayGuard>;

const denied = () => fail(401, "unauthorized", "unauthorized");

/** Checks time, signature and replay of a request signed by `signPub` (device `id`); an error response, or null when fine. */
async function checkSigned(req: Request, body: string, id: string, signPub: string | null, cfg: Config, guard: ReplayGuard): Promise<Response | null> {
  const time = req.headers.get("x-cm-time") ?? "";
  const sig = strictB64(req.headers.get("x-cm-sig"), SIG_BYTES);
  if (!/^\d{10,16}$/.test(time) || !sig) return denied();
  if (Math.abs(Date.now() - Number(time)) > cfg.relay.skewMs) return fail(401, "request time is too far from the server clock", "stale");
  if (!signPub) return denied();
  const url = new URL(req.url);
  const text = `v1\n${req.method}\n${url.pathname}${url.search}\n${time}\n${createHash("sha256").update(body).digest("hex")}`;
  try {
    const key = await crypto.subtle.importKey("raw", Buffer.from(signPub, "base64"), "Ed25519", false, ["verify"]);
    if (!(await crypto.subtle.verify("Ed25519", key, new Uint8Array(sig), new TextEncoder().encode(text)))) return denied();
  } catch {
    return denied(); // a malformed key or signature is simply "not valid"
  }
  const seen = guard.check(id, sig);
  if (seen === "replayed") return fail(401, "this request was already seen", "replayed");
  if (seen === "device-full") return fail(429, "this device sent too many requests recently, slow down", "quota", undefined, { "retry-after": "60" });
  return seen === "full" ? fail(503, "too many recent requests from this device, try again shortly", "busy", undefined, { "retry-after": "60" }) : null;
}

/** Authenticates a request from a registered device; the device, or an error response. */
export async function authenticate(req: Request, body: string, cfg: Config, db: Database, guard: ReplayGuard): Promise<PeerDevice | Response> {
  const id = req.headers.get("x-cm-device") ?? "";
  const device = DEVICE_ID_RE.test(id) ? getDevice(db, id) : null;
  const bad = await checkSigned(req, body, id, device?.signPub ?? null, cfg, guard);
  if (bad) return bad;
  const now = Date.now();
  if (device && now - device.lastSeen >= PEER_SEEN_GRANULARITY_MS) db.query("UPDATE peer_device SET last_seen = ? WHERE id = ?").run(now, id);
  return device!;
}

/**
 * POST /v1/peers/register: `{ signPub, boxPub, boxSig, name }`, signed with the key it names (proves possession). `boxSig`
 * must be that key's signature of the box binding text. Registering again updates the name and encryption key.
 */
export async function registerDevice(req: Request, body: string, cfg: Config, db: Database, guard: ReplayGuard): Promise<Response> {
  let input: Record<string, unknown>;
  try { input = JSON.parse(body) as Record<string, unknown>; } catch { return fail(400, "body must be valid JSON"); }
  const { signPub, boxPub, boxSig, name } = input;
  if (!isKey(signPub) || !isKey(boxPub)) return fail(400, "signPub and boxPub must be canonical base64 of 32 raw bytes");
  if (typeof name !== "string" || name.trim().length < 1 || name.length > NAME_MAX) return fail(400, `name must be 1-${NAME_MAX} characters`);
  const id = deviceIdOf(signPub);
  const sigBytes = strictB64(boxSig, SIG_BYTES);
  if (!sigBytes) return fail(400, "boxSig must be canonical base64 of 64 bytes");
  try {
    const key = await crypto.subtle.importKey("raw", Buffer.from(signPub, "base64"), "Ed25519", false, ["verify"]);
    if (!(await crypto.subtle.verify("Ed25519", key, new Uint8Array(sigBytes),new TextEncoder().encode(boxBindingText(id, boxPub))))) return fail(400, "boxSig does not match signPub and boxPub", "bad-box-sig");
  } catch {
    return fail(400, "boxSig does not match signPub and boxPub", "bad-box-sig");
  }
  if (req.headers.get("x-cm-device") !== id) return denied();
  const bad = await checkSigned(req, body, id, signPub, cfg, guard);
  if (bad) return bad;
  const known = db.query("SELECT 1 FROM peer_device WHERE id = ?").get(id) !== null;
  if (!known && (db.query("SELECT COUNT(*) AS n FROM peer_device").get() as { n: number }).n >= cfg.relay.devicesMax) return fail(503, "the relay has no room for more devices", "relay-full");
  const now = Date.now();
  db.query(`INSERT INTO peer_device (id, sign_pub, box_pub, box_sig, name, created_at, last_seen) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)
    ON CONFLICT(id) DO UPDATE SET box_pub = excluded.box_pub, box_sig = excluded.box_sig, name = excluded.name, last_seen = excluded.last_seen`).run(id, signPub, boxPub, boxSig as string, name.trim(), now);
  return json(200, { deviceId: id });
}
