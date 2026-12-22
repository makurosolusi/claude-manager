import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { withFileLock } from "../storage/file.lock.ts";
import { actorOf, requestInfo } from "./access.guard.ts";
import type { PairRefusal } from "./gate.contracts.ts";
import { createSessionToken } from "./write.guard.ts";

// `devices.json` (PLAN/10 §10.2): paired devices and live pair codes. The dashboard side owns it (this module, its
// API and the `devices` CLI); the host never touches it. Only sha256 hashes of tokens and codes are stored.

export const DEVICE_COOKIE = "cm_device";
/** Cookie lifetime: one year. */
export const DEVICE_COOKIE_MAX_AGE_S = 31_536_000;
export const PAIR_CODE_TTL_MS = 10 * 60_000;
export const PAIR_CODE_LENGTH = 8;
/** Live codes kept; a newer one pushes out the oldest. */
export const MAX_LIVE_CODES = 3;
export const PAIR_MAX_FAILURES = 10;
export const PAIR_FAILURE_WINDOW_MS = 60_000;
export const PAIR_LOCKOUT_MS = 5 * 60_000;
/** Failures across all IPs within PAIR_FAILURE_WINDOW_MS that cancel every live code (a spread-out guessing attack). */
export const PAIR_GLOBAL_MAX_FAILURES = 30;
/** lastSeenAt is written at most this often per device, so reads don't rewrite the file each request. */
export const LAST_SEEN_WRITE_MS = 10 * 60_000;
export const MAX_DEVICE_NAME = 40;
const MAX_UA = 80;
const ID_BYTES = 6;
// Crockford base32: no I, L, O, U, so a code read off a screen is hard to mistype.
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const [FILE_MODE, DIR_MODE] = [0o600, 0o700];

export interface Device { id: string; name: string; tokenHash: string; createdAt: string; lastSeenAt: string; ua: string }
/** A device as the API and CLI show it (no hash). */
export type DeviceView = Omit<Device, "tokenHash">;
interface PairCode { codeHash: string; expiresAt: string }
interface DevicesFile { version: 1; devices: Device[]; codes: PairCode[] }

export const devicesPath = () => join(appDir(), "devices.json");
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const view = ({ tokenHash: _, ...d }: Device): DeviceView => d;

let cache: { key: string; path: string; data: DevicesFile } | null = null;
const revokeListeners = new Set<(deviceId: string) => void>();

/** Called with each revoked device id (API, CLI or hand edit), so the WebSocket layer can close its sockets. Returns an unsubscribe. */
export function onRevoke(cb: (deviceId: string) => void): () => void {
  revokeListeners.add(cb);
  return () => revokeListeners.delete(cb);
}

function emitRevoked(ids: string[]) {
  for (const id of ids) for (const cb of revokeListeners) cb(id);
}

const statKey = (path: string) => {
  const s = statSync(path);
  return `${s.mtimeMs}:${s.ino}:${s.size}`;
};

function parse(path: string, text: string): DevicesFile {
  let data: Partial<DevicesFile>;
  try {
    data = JSON.parse(text);
  } catch (err) {
    throw new Error(`invalid JSON in ${path}: ${(err as Error).message}`, { cause: err });
  }
  if (data?.version !== 1 || !Array.isArray(data.devices) || !Array.isArray(data.codes)) throw new Error(`${path}: unsupported version or missing lists`);
  return data as DevicesFile;
}

/** The file, re-read only when its mtime/inode/size changes; devices that vanished since the last read fire onRevoke. */
function load(): DevicesFile {
  const path = devicesPath();
  let key: string;
  try {
    key = statKey(path);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw new Error(`stat devices ${path}: ${(err as Error).message}`, { cause: err });
    key = "missing";
  }
  if (cache?.path === path && cache.key === key) return cache.data;
  const data = key === "missing" ? { version: 1 as const, devices: [], codes: [] } : parse(path, readFileSync(path, "utf8"));
  const gone = cache?.path === path ? cache.data.devices.filter((d) => !data.devices.some((n) => n.id === d.id)).map((d) => d.id) : [];
  cache = { key, path, data };
  emitRevoked(gone);
  return data;
}

/** Atomic write (tmp 0600, rename) in a 0700 dir; refreshes the cache so our own write is not re-read as a change. */
function save(data: DevicesFile) {
  const path = devicesPath();
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    mkdirSync(appDir(), { recursive: true, mode: DIR_MODE });
    rmSync(tmp, { force: true }); // a leftover tmp would keep its old mode
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: FILE_MODE });
    renameSync(tmp, path);
    cache = { key: statKey(path), path, data };
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new Error(`write devices ${path}: ${(err as Error).message}`, { cause: err });
  }
}

const live = (codes: PairCode[], now: Date) => codes.filter((c) => Date.parse(c.expiresAt) > now.getTime());

/** Every read-modify-write of devices.json runs under one cross-process lock, so the CLI and dashboard never drop each other's change. */
function mutate<T>(fn: (data: DevicesFile) => T): Promise<T> {
  mkdirSync(appDir(), { recursive: true, mode: DIR_MODE }); // before the lock, which would create the dir with default mode
  return withFileLock(`${devicesPath()}.lock`, async () => fn(load()));
}

/** Uppercases and maps look-alikes (I/L → 1, O → 0), dropping spaces and dashes. */
export const normalizeCode = (raw: string) => raw.toUpperCase().replace(/[\s-]/g, "").replace(/[IL]/g, "1").replace(/O/g, "0");

/** A new single-use pair code (Crockford base32), valid PAIR_CODE_TTL_MS; at most MAX_LIVE_CODES stay live. */
export async function pairCode(now = new Date()): Promise<{ code: string; expiresAt: string }> {
  const bytes = crypto.getRandomValues(new Uint8Array(PAIR_CODE_LENGTH));
  const code = Array.from(bytes, (b) => CROCKFORD[b & 31]).join(""); // 32 symbols: the low 5 bits are unbiased
  const expiresAt = new Date(now.getTime() + PAIR_CODE_TTL_MS).toISOString();
  await mutate((data) => save({ ...data, codes: [...live(data.codes, now), { codeHash: sha256(code), expiresAt }].slice(-MAX_LIVE_CODES) }));
  return { code, expiresAt };
}

// ponytail: failures live in this process's memory; a dashboard restart clears a lockout. Persist if that matters.
const failures = new Map<string, { at: number[]; lockedUntil: number }>();
let globalFailures: number[] = [];

/** Clears the rate limiter (tests). */
export const resetPairLimits = () => {
  failures.clear();
  globalFailures = [];
};

const inWindow = (t: number) => (a: number) => t - a < PAIR_FAILURE_WINDOW_MS;

/** Drops failures older than the window and entries with nothing left, so the map can't grow without bound. */
function pruneFailures(t: number) {
  for (const [ip, e] of failures) {
    e.at = e.at.filter(inWindow(t));
    if (e.at.length === 0 && e.lockedUntil <= t) failures.delete(ip);
  }
  globalFailures = globalFailures.filter(inWindow(t));
}

/** Counts one failure for `ip`; true when the global cap was hit (the caller then cancels every live code). */
function recordFailure(ip: string, t: number): boolean {
  const entry = failures.get(ip) ?? { at: [], lockedUntil: 0 };
  entry.at.push(t);
  if (entry.at.length >= PAIR_MAX_FAILURES) entry.lockedUntil = t + PAIR_LOCKOUT_MS;
  failures.set(ip, entry);
  globalFailures.push(t);
  if (globalFailures.length < PAIR_GLOBAL_MAX_FAILURES) return false;
  globalFailures = [];
  return true;
}

export type PairResult =
  | { ok: true; token: string; device: DeviceView }
  | { ok: false; status: 403 | 429; code: PairRefusal; error: string; retryAfterS?: number };

/**
 * Trades a live code for a device token (returned once, stored hashed). PAIR_MAX_FAILURES per window per IP →
 * PAIR_LOCKOUT_MS lockout (429); PAIR_GLOBAL_MAX_FAILURES per window across all IPs cancels every live code.
 */
export function pair(code: string, name: string, ip: string, ua = "", now = new Date()): Promise<PairResult> {
  const t = now.getTime();
  pruneFailures(t);
  const lockedUntil = failures.get(ip)?.lockedUntil ?? 0;
  if (lockedUntil > t) {
    return Promise.resolve({ ok: false, status: 429, code: "too-many", error: "too many failed pair attempts; try again later", retryAfterS: Math.ceil((lockedUntil - t) / 1000) });
  }
  return mutate((data) => pairLocked(data, code, name, ip, ua, now));
}

function pairLocked(data: DevicesFile, code: string, name: string, ip: string, ua: string, now: Date): PairResult {
  const codes = live(data.codes, now);
  const hash = sha256(normalizeCode(code));
  if (!codes.some((c) => c.codeHash === hash)) {
    if (recordFailure(ip, now.getTime())) {
      save({ ...data, codes: [] });
      console.warn(`devices: ${PAIR_GLOBAL_MAX_FAILURES} failed pair attempts within ${PAIR_FAILURE_WINDOW_MS / 1000} s; cancelled every live pair code`);
    }
    return { ok: false, status: 403, code: "bad-code", error: "invalid, used or expired pair code" };
  }
  const token = createSessionToken();
  const stamp = now.toISOString();
  const device: Device = {
    id: Buffer.from(crypto.getRandomValues(new Uint8Array(ID_BYTES))).toString("hex"),
    name: name.trim().slice(0, MAX_DEVICE_NAME) || "Device",
    tokenHash: sha256(token),
    createdAt: stamp,
    lastSeenAt: stamp,
    ua: ua.slice(0, MAX_UA),
  };
  save({ ...data, devices: [...data.devices, device], codes: codes.filter((c) => c.codeHash !== hash) });
  failures.delete(ip);
  return { ok: true, token, device: view(device) };
}

const tokenOf = (req: Request) => new Bun.CookieMap(req.headers.get("cookie") ?? "").get(DEVICE_COOKIE);

/** The request still carries a pairing cookie; without a device behind it (deviceOf), that device was removed. */
export const wasPaired = (req: Request): boolean => !!tokenOf(req);

/** The paired device behind the request's `cm_device` cookie, or null. Bumps lastSeenAt at most every LAST_SEEN_WRITE_MS. */
export function deviceOf(req: Request, now = new Date()): DeviceView | null {
  const actor = actorOf(req); // built in this process: its sender takes the device's place in `by` fields
  if (actor) return { id: actor, name: actor, createdAt: now.toISOString(), lastSeenAt: now.toISOString(), ua: "" };
  const token = tokenOf(req);
  if (!token) return null;
  const data = load();
  const hash = sha256(token);
  const device = data.devices.find((d) => d.tokenHash === hash);
  if (!device) return null;
  if (stale(device, now) && !bumping.has(device.id)) void bumpLastSeen(device.id, now);
  return view(device);
}

/** Who sent a write, for host verbs and audit lines: "loopback", the paired device's id, or "unknown". */
export const actedBy = (req: Request): string => (requestInfo(req).loopback ? "loopback" : (deviceOf(req)?.id ?? "unknown"));

const stale = (d: Device, now: Date) => now.getTime() - Date.parse(d.lastSeenAt) > LAST_SEEN_WRITE_MS;
const bumping = new Set<string>();

/** lastSeenAt write under the lock, off the request path; re-checked inside, since another process may have bumped it. */
async function bumpLastSeen(id: string, now: Date): Promise<void> {
  bumping.add(id);
  try {
    await mutate((data) => {
      if (!data.devices.some((d) => d.id === id && stale(d, now))) return;
      save({ ...data, devices: data.devices.map((d) => (d.id === id ? { ...d, lastSeenAt: now.toISOString() } : d)) });
    });
  } catch (err) {
    // The device is still valid; a failed lastSeen bump must not fail the request.
    console.warn(`devices: update lastSeen for ${id}: ${(err as Error).message}`);
  } finally {
    bumping.delete(id);
  }
}

export const listDevices = (): DeviceView[] => load().devices.map(view);

/** Removes one device (or all with "*"); fires onRevoke per device; returns the revoked ids. */
export function revoke(deviceId: string): Promise<string[]> {
  return mutate((data) => {
    const gone = data.devices.filter((d) => deviceId === "*" || d.id === deviceId).map((d) => d.id);
    if (gone.length === 0) return [];
    save({ ...data, devices: data.devices.filter((d) => !gone.includes(d.id)) });
    emitRevoked(gone);
    return gone;
  });
}
