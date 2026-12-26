import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { clonesDir, profileDir, profilesDir, profilesFile } from "./browser.paths.ts";
import { profileSizes } from "./browser.profiles.size.ts";

/** Public record of one named profile; holds no secrets. */
export interface ProfileInfo {
  name: string;
  note: string;
  createdAt: string;
  lastLoginAt: string | null;
  lastUsedAt: string | null;
  /** When the owner last opened or took over a browser on the profile itself; never cleared. */
  ownerUsedAt?: string | null;
  /** Born after owner use started being recorded, so no ownerUsedAt means he never drove it. */
  ownerTracked?: boolean;
  /** Owner id of the live session holding the profile exclusively, else null. */
  heldBy: string | null;
  /** Size on disk at the last background measurement; null when not measured yet. */
  bytes: number | null;
}

/** Result of acquireProfile: dir to pass to --profile, clone dir name (or null), a caller-facing warning, and release(). */
export interface AcquiredProfile {
  dir: string;
  clone: string | null;
  warning: string | null;
  release(): Promise<void>;
}

interface StoredProfile { note: string; createdAt: string; lastLoginAt: string | null; lastUsedAt: string | null; heldBy: string | null; ownerUsedAt: string | null; ownerTracked?: boolean }
interface StoredClone { profile: string; ownerId: string; at: number; reserved?: boolean }
interface Store { profiles: Record<string, StoredProfile>; clones: Record<string, StoredClone> }

/** Chrome writes cookies lazily, so a clone made right after a login can miss it (wave-0 spike S2). */
export const CLONE_WARNING = "this is a copy of a busy profile: logins made in the last ~35 s may be missing";
/** A lock is only held for a JSON read-modify-write, never for a copy; past this age its holder is presumed dead. */
const LOCK_STALE_MS = 60_000;
/** A name reserved for a copy that never finished (crashed process) is reclaimable after this. */
const RESERVE_MAX_MS = 10 * 60_000;
const LOCK_WAIT_MS = 10_000;
const LOCK_POLL_MS = 25;
/** A fresh clone or hold has no session record yet; the sweep leaves it alone for this long. */
export const CLONE_GRACE_MS = 60_000;
const COOKIE_FILES = [join("Default", "Network", "Cookies"), join("Default", "Cookies")];

type HolderCheck = (ownerId: string) => boolean;
/** Without a liveness check a recorded holder counts as live, so a profile is never shared by mistake. */
let holderLive: HolderCheck = () => true;
/** Inject how to tell whether a holder (session owner id) is still alive; G5 supplies the registry-backed check. */
export const setHolderCheck = (fn: HolderCheck | null): void => { holderLive = fn ?? (() => true); };

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const lockPath = () => `${profilesFile()}.lock`;

const lockPidFile = () => join(lockPath(), "pid");
function pidAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; }
}
/** Stale when the recorded pid is dead, or the lock is older than LOCK_STALE_MS (also when no pid was written yet). */
function lockStale(): boolean {
  const tooOld = Date.now() - statSync(lockPath()).mtimeMs > LOCK_STALE_MS;
  let pid = NaN;
  try { pid = Number(readFileSync(lockPidFile(), "utf8")); } catch { /* pid not written yet: judge by age alone */ }
  return tooOld || (Number.isInteger(pid) && pid > 0 && !pidAlive(pid));
}

/** One try at the lock; false when someone holds it. */
function tryLock(): boolean {
  try { mkdirSync(lockPath()); writeFileSync(lockPidFile(), String(process.pid)); return true; } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw new Error(`profiles lock ${lockPath()}: ${(e as Error).message}`);
    return false;
  }
}
const unlock = () => rmSync(lockPath(), { recursive: true, force: true });

/** Cross-process lock: mkdir is atomic and records our pid; held only for a JSON read-modify-write or a rename, never during a copy. */
export async function withProfilesLock<T>(fn: () => T | Promise<T>): Promise<T> {
  mkdirSync(profilesDir(), { recursive: true });
  const deadline = Date.now() + LOCK_WAIT_MS;
  for (;;) {
    if (tryLock()) break;
    let stale: boolean;
    try { stale = lockStale(); } catch { continue; /* released between the two calls: retry */ }
    if (stale) { rmSync(lockPath(), { recursive: true, force: true }); continue; }
    if (Date.now() > deadline) throw new Error(`profiles lock ${lockPath()} busy for ${LOCK_WAIT_MS} ms`);
    await sleep(LOCK_POLL_MS);
  }
  try { return await fn(); } finally { unlock(); }
}

export function readStore(): Store {
  let raw: string;
  try { raw = readFileSync(profilesFile(), "utf8"); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { profiles: {}, clones: {} };
    throw new Error(`read ${profilesFile()}: ${(e as Error).message}`);
  }
  try {
    const j = JSON.parse(raw) as Partial<Store>;
    return { profiles: j.profiles ?? {}, clones: j.clones ?? {} };
  } catch (e) { throw new Error(`${profilesFile()} is not valid JSON: ${(e as Error).message}`); }
}

/** Atomic write: temp file in the same directory, then rename. */
export function writeStore(s: Store): void {
  const tmp = `${profilesFile()}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(s, null, 2) + "\n");
  renameSync(tmp, profilesFile());
}

const now = () => new Date().toISOString();
/** A folder without an entry is as old as the folder; only a profile with no folder yet is born now, and tracked. */
const fresh = (name: string): StoredProfile => {
  const dir = join(profilesDir(), name);
  const found = existsSync(dir);
  return { note: "", createdAt: found ? statSync(dir).birthtime.toISOString() : now(), lastLoginAt: null, lastUsedAt: null, heldBy: null, ownerUsedAt: null, ...(!found && { ownerTracked: true }) };
};
/** Held by someone else who is live; the acquirer's own id means the earlier session with that id is gone, so free. */
const isHeld = (p: StoredProfile | undefined, me?: string): boolean => !!p?.heldBy && p.heldBy !== me && holderLive(p.heldBy);
const liveClonesOf = (s: Store, name: string) => Object.values(s.clones).filter((c) => c.profile === name && (c.reserved || holderLive(c.ownerId)));
/** A live session holds the profile or one of its copies. */
export const inUse = (s: Store, name: string): boolean => isHeld(s.profiles[name]) || liveClonesOf(s, name).length > 0;
const info = (name: string, p: StoredProfile, sizes = profileSizes()): ProfileInfo => ({ name, note: p.note, createdAt: p.createdAt, lastLoginAt: p.lastLoginAt, lastUsedAt: p.lastUsedAt, heldBy: p.heldBy, ownerUsedAt: p.ownerUsedAt ?? null, ownerTracked: p.ownerTracked, bytes: sizes.get(name) ?? null });

/** A trashed profile carries its metadata in this file (Chrome ignores it), so a restore from anywhere brings it back. */
export const META_FILE = ".cm-profile.json";
const metaPath = (name: string) => join(profilesDir(), name, META_FILE);

/** The metadata that travelled with a restored profile; null when there is none or it is unreadable. */
function travelled(name: string): StoredProfile | null {
  const file = metaPath(name);
  try {
    const m = JSON.parse(readFileSync(file, "utf8")) as Partial<StoredProfile>;
    const at = (v: unknown) => (typeof v === "string" ? v : null);
    return { note: typeof m.note === "string" ? m.note : "", createdAt: at(m.createdAt) ?? fresh(name).createdAt, lastLoginAt: at(m.lastLoginAt), lastUsedAt: at(m.lastUsedAt), heldBy: null, ownerUsedAt: at(m.ownerUsedAt), ...(m.ownerTracked === true && { ownerTracked: true }) };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") console.warn(`browser: ${file} is not readable, its note and times are lost: ${(e as Error).message}`);
    return null;
  }
}

/** Moves travelled metadata into the store (an existing entry wins) and removes the files. Call under the profiles lock. */
export function readBack(names: readonly string[]): void {
  const found = names.filter((n) => existsSync(metaPath(n)));
  if (!found.length) return;
  const s = readStore();
  for (const n of found) s.profiles[n] ??= travelled(n) ?? fresh(n);
  writeStore(s);
  for (const n of found) rmSync(metaPath(n), { force: true });
}

const cpArgs = (): string[] => process.platform === "darwin" ? ["-c", "-R"] : process.platform === "linux" ? ["--reflink=auto", "-R"] : ["-R"];
const cookieStamp = (dir: string) => COOKIE_FILES.map((f) => { try { const st = statSync(join(dir, f)); return `${st.size}:${st.mtimeMs}`; } catch { return "-"; /* no cookie file yet */ } }).join("|");

function stripSingleton(dir: string): void {
  for (const f of readdirSync(dir)) if (f.startsWith("Singleton")) rmSync(join(dir, f), { recursive: true, force: true });
}

function copyProfile(src: string, dst: string): void {
  const run = () => {
    rmSync(dst, { recursive: true, force: true });
    const r = Bun.spawnSync(["cp", ...cpArgs(), src, dst]);
    if (r.exitCode !== 0) throw new Error(`cp ${src} -> ${dst} failed: ${r.stderr.toString().trim()}`);
  };
  const before = cookieStamp(src);
  run();
  // Chrome rewrote Cookies while we copied: the copy may be torn, so copy once more.
  if (cookieStamp(src) !== before) run();
  stripSingleton(dst);
}

let copyImpl: (src: string, dst: string) => void = copyProfile;
/** Test seam: replace the copy step (null restores cp). */
export const setCopyFn = (fn: ((src: string, dst: string) => void) | null): void => { copyImpl = fn ?? copyProfile; };

/**
 * Take the named profile for `ownerId`: exclusive when free, else a clone in profiles/.clones/<name>-<n>.
 * release() frees the exclusive hold or deletes the clone.
 */
export async function acquireProfile(name: string, ownerId: string): Promise<AcquiredProfile> {
  const dir = profileDir(name);
  // Step 1 (locked): take the profile, or reserve a clone name. The copy itself runs outside the lock.
  const step1 = await withProfilesLock((): AcquiredProfile | string => {
    readBack([name]);
    const s = readStore();
    const p = (s.profiles[name] ??= fresh(name));
    p.lastUsedAt = now();
    mkdirSync(dir, { recursive: true });
    if (!isHeld(p, ownerId)) {
      p.heldBy = ownerId;
      writeStore(s);
      return { dir, clone: null, warning: null, release: () => releaseExclusive(name, ownerId) };
    }
    mkdirSync(clonesDir(), { recursive: true });
    let n = 1;
    while (s.clones[`${name}-${n}`] || existsSync(join(clonesDir(), `${name}-${n}`))) n++;
    const cloneName = `${name}-${n}`;
    s.clones[cloneName] = { profile: name, ownerId, at: Date.now(), reserved: true };
    writeStore(s);
    return cloneName;
  });
  if (typeof step1 !== "string") return step1;
  const cloneName = step1;
  const cloneDir = join(clonesDir(), cloneName);
  try {
    copyImpl(dir, cloneDir);
  } catch (e) {
    await releaseClone(cloneName);
    throw new Error(`clone of profile ${name} for ${ownerId}: ${(e as Error).message}`);
  }
  // Step 3 (locked): the copy is complete, so the reservation becomes a normal clone record.
  await withProfilesLock(() => {
    const s = readStore();
    s.clones[cloneName] = { profile: name, ownerId, at: Date.now() };
    writeStore(s);
  });
  return { dir: cloneDir, clone: cloneName, warning: CLONE_WARNING, release: () => releaseClone(cloneName) };
}

const releaseExclusive = (name: string, ownerId: string) => withProfilesLock(() => {
  const s = readStore();
  if (s.profiles[name]?.heldBy === ownerId) { s.profiles[name]!.heldBy = null; writeStore(s); }
});

const releaseClone = (cloneName: string) => withProfilesLock(() => {
  rmSync(join(clonesDir(), cloneName), { recursive: true, force: true });
  const s = readStore();
  if (s.clones[cloneName]) { delete s.clones[cloneName]; writeStore(s); }
});

/** Every profile on disk or in profiles.json, sorted by name. */
export function listProfiles(): ProfileInfo[] {
  const dirs = !existsSync(profilesDir()) ? [] : readdirSync(profilesDir(), { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => e.name);
  // Restored profiles are read back here; while someone else holds the lock, the next call does it.
  if (dirs.some((n) => existsSync(metaPath(n))) && tryLock()) {
    try { readBack(dirs); } finally { unlock(); }
  }
  const s = readStore();
  const sizes = profileSizes();
  return [...new Set([...Object.keys(s.profiles), ...dirs])].sort().map((n) => {
    const p = s.profiles[n] ?? travelled(n) ?? fresh(n);
    return info(n, { ...p, heldBy: isHeld(p) ? p.heldBy : null }, sizes);
  });
}

/** Update a profile's note or login time (creates its metadata entry); returns the new record. */
export const noteProfile = async (name: string, patch: { note?: string; lastLoginAt?: string }): Promise<ProfileInfo> => {
  profileDir(name);
  return withProfilesLock(() => {
    readBack([name]);
    const s = readStore();
    const p = (s.profiles[name] ??= fresh(name));
    if (patch.note !== undefined) p.note = patch.note;
    if (patch.lastLoginAt !== undefined) p.lastLoginAt = patch.lastLoginAt;
    writeStore(s);
    return info(name, p);
  });
};

/** Records that the owner drove a browser on this profile: he may have logged in by hand. */
export const markOwnerUsed = (name: string): Promise<void> => withProfilesLock(() => {
  readBack([name]);
  const s = readStore();
  (s.profiles[name] ??= fresh(name)).ownerUsedAt = now();
  writeStore(s);
});

/**
 * The owner drives this session, or can in its window: remember it on the profile. A copy is thrown away at close, so
 * it does not count. Not awaited, and a failure is only logged: it must never delay or undo what was asked for.
 */
export function noteOwnerUse(rec: { id: string; profile: string; clone: string | null }): void {
  if (rec.clone) return;
  // One retry: a tracked profile with a lost mark would read as never used by him.
  markOwnerUsed(rec.profile).catch(() => markOwnerUsed(rec.profile)).catch((err: Error) => console.warn(`browser: owner use of profile ${rec.profile} (session ${rec.id}) not recorded: ${err.message}`));
}

/**
 * Reap tick: delete clones whose owner is not a live session and free exclusive holds of dead owners.
 * Entries younger than `graceMs` are kept (their session record may not exist yet). Returns removed clone names.
 */
export const sweepClones = (liveSessionIds: Iterable<string>, graceMs = CLONE_GRACE_MS): Promise<string[]> => {
  const live = new Set(liveSessionIds);
  return withProfilesLock(() => {
    const s = readStore();
    const removed: string[] = [];
    const known = existsSync(clonesDir()) ? readdirSync(clonesDir()) : [];
    for (const c of new Set([...known, ...Object.keys(s.clones)])) {
      const rec = s.clones[c];
      if (rec?.reserved && Date.now() - rec.at < RESERVE_MAX_MS) continue; // copy in progress
      if (rec && (live.has(rec.ownerId) || Date.now() - rec.at < graceMs)) continue;
      if (!rec && graceMs > 0 && Date.now() - statSync(join(clonesDir(), c)).mtimeMs < graceMs) continue; // dir with no record yet
      rmSync(join(clonesDir(), c), { recursive: true, force: true });
      delete s.clones[c];
      removed.push(c);
    }
    for (const p of Object.values(s.profiles)) {
      const young = p.lastUsedAt !== null && Date.now() - Date.parse(p.lastUsedAt) < graceMs;
      if (p.heldBy && !live.has(p.heldBy) && !young) p.heldBy = null;
    }
    writeStore(s);
    return removed;
  });
};
