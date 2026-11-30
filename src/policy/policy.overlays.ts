import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { appDir } from "../app.paths.ts";
import { ensureHostDir } from "../host/host.paths.ts";
import type { Capability, PolicyFs } from "./policy.types.ts";

// Overlays (v2.0.0): time-boxed Allow cells on top of the matrix, in one file the hook reads. Sources: the owner's
// "Allow for 24 h" (`by: "owner"`), manager grants (`by: "manager:<sessionId>"`) and sleep's night cells (`by: "sleep"`).
// An overlay never lifts an owner Deny; `decide` enforces that. Hook fast path: node:fs only, no config, no sqlite.

/** One overlay: `row.cap` reads as allow until `until` (ISO). */
export interface Overlay { id: string; row: string; cap: Capability; until: string; by: string; reason?: string }
/** What the owner lets managers grant (the snapshot's `delegate`). */
export interface GrantScope { caps: Capability[]; maxTtlMin: number }

export const OVERLAYS_VERSION = 1;
/** Size cap: a bigger file is not ours, so no overlay applies. */
export const OVERLAYS_MAX_CHARS = 512 * 1024;
export const OVERLAY_REASON_MAX = 300;
export const OWNER_BY = "owner", SLEEP_BY = "sleep", MANAGER_BY_PREFIX = "manager:";
const MINUTE_MS = 60_000;

/** `~/.claude-manager/host/overlays.json`. */
export const overlaysPath = () => join(appDir(), "host", "overlays.json");

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === "string" && v.length > 0;

/** True for a well-formed overlay record (the capability name is checked by the matrix lookup, not here). */
export function isOverlay(v: unknown): v is Overlay {
  if (!isRecord(v) || !isText(v.id) || !isText(v.row) || !isText(v.cap) || !isText(v.by)) return false;
  return typeof v.until === "string" && !Number.isNaN(Date.parse(v.until)) && (v.reason === undefined || typeof v.reason === "string");
}

/** The manager session id of a `manager:<id>` overlay, else null. */
export const managerOf = (o: Pick<Overlay, "by">): string | null => (o.by.startsWith(MANAGER_BY_PREFIX) ? o.by.slice(MANAGER_BY_PREFIX.length) : null);

/** Why a manager overlay is outside the owner's delegation (cap not delegated, or longer than maxTtlMin from now), else null. */
export function delegationProblem(o: Pick<Overlay, "cap" | "until">, scope: GrantScope, now: Date): string | null {
  if (!scope.caps.includes(o.cap)) return `${o.cap} is outside the delegated scope (${scope.caps.join(", ") || "none"})`;
  if (Date.parse(o.until) - now.getTime() > scope.maxTtlMin * MINUTE_MS) return `longer than the ${scope.maxTtlMin}-minute limit`;
  return null;
}

/** Every well-formed overlay in the file, expired ones included; empty when missing, oversized or malformed (fail safe). */
export function readOverlays(fs: PolicyFs): Overlay[] {
  try {
    const text = fs.readText(overlaysPath());
    if (text === null || text.length > OVERLAYS_MAX_CHARS) return [];
    const file: unknown = JSON.parse(text);
    if (!isRecord(file) || file.version !== OVERLAYS_VERSION || !Array.isArray(file.overlays)) return [];
    return file.overlays.filter(isOverlay);
  } catch (err) {
    // Fail safe: a bad file means no overlay, so every cell decides as the matrix says. Only a parse error is ours.
    if (err instanceof SyntaxError) return [];
    throw new Error(`read overlays ${overlaysPath()}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
}

/**
 * Overlays in force for a hook call in session `sessionId` at `now`: unexpired, and a manager's only inside its own
 * session. With `scope` (the snapshot's delegate), a manager overlay outside it is dropped, so narrowing the
 * delegation cuts grants off at once. One file read.
 */
export function activeOverlays(fs: PolicyFs, sessionId: unknown, now: Date, scope?: GrantScope): Overlay[] {
  const t = now.getTime();
  return readOverlays(fs).filter((o) => {
    if (Date.parse(o.until) <= t) return false;
    const manager = managerOf(o);
    if (manager === null) return true;
    return manager === sessionId && (!scope || delegationProblem(o, scope, now) === null);
  });
}

/** Writes the unexpired `overlays` atomically (dir 0700, file 0600); removes the file when none are left. */
export function writeOverlays(overlays: Overlay[], now: Date): Overlay[] {
  const path = overlaysPath();
  const kept = overlays.filter((o) => Date.parse(o.until) > now.getTime());
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    if (!kept.length) {
      rmSync(path, { force: true });
      return kept;
    }
    const text = `${JSON.stringify({ version: OVERLAYS_VERSION, overlays: kept })}\n`;
    if (text.length > OVERLAYS_MAX_CHARS) throw new Error("the file would pass its size cap; revoke some overlays first");
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    chmodSync(dirname(path), 0o700);
    writeFileSync(tmp, text, { mode: 0o600 });
    renameSync(tmp, path);
    return kept;
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new Error(`write overlays ${path}: ${err instanceof Error ? err.message : String(err)}`, { cause: err });
  }
}

/**
 * Read-modify-write under `overlays.json.lock`: `fn` gets every overlay (expired included) and returns the new list;
 * writes only on a change. The host (grants, owner allows), `claude-manager grant` and an apply (sleep, migration) all
 * write the file. The lock module loads on first use: the hook only reads overlays.
 */
export async function updateOverlays(fs: PolicyFs, fn: (list: Overlay[]) => Overlay[], now: Date): Promise<Overlay[]> {
  ensureHostDir(); // before the lock, which would create the dir with the default mode
  const { withFileLock } = await import("../storage/file.lock.ts");
  return withFileLock(`${overlaysPath()}.lock`, async () => {
    const before = readOverlays(fs);
    const after = fn(before);
    return JSON.stringify(after) === JSON.stringify(before) ? after : writeOverlays(after, now);
  });
}

/** `list` with its sleep overlays replaced by `night`. */
export const withNight = (list: Overlay[], night: Overlay[]): Overlay[] => [...list.filter((o) => o.by !== SLEEP_BY), ...night];
