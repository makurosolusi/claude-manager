import { readFileSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { compareVersions, releaseVersion } from "./update.service.ts";
import { writeStateFile } from "./update.progress.ts";

// Auto-update: when a new release may be installed by itself. The decision is a pure function of facts the dashboard
// tick (commands/dashboard.update.tick.ts) gathers; the install itself is the Update button's run (update.run.ts), so
// the checksum, rollback and lossless restart are the same ones.

/** A release must be this old before it is installed by itself: a bad release is usually pulled within a day. */
export const SOAK_MS = 24 * 60 * 60_000;
/** A ready release that waits this long on busy chats or open terminals gets one notice. */
export const WAIT_NOTICE_MS = 72 * 60 * 60_000;

export type AutoWait = "off" | "not-supervised" | "not-installable" | "up-to-date" | "soak" | "failed-before" | "busy" | "terminals" | "check-failed";
export type AutoDecision = { act: "install"; version: string } | { act: "wait"; why: AutoWait };

export interface AutoFacts {
  /** config `autoUpdate` (a missing key reads as on). */
  enabled: boolean;
  /** A service supervises this dashboard, so it can restart itself, and it is not read-only. */
  supervised: boolean;
  installable: boolean;
  /** The running version (package.json). */
  current: string;
  /** Latest release tag, or null when the check failed. */
  latestTag: string | null;
  /** When the latest release was published (ms); null when unknown. */
  publishedAt: number | null;
  now: number;
  /** Versions held back on this computer (update.held.ts). */
  failed: readonly string[];
  busyChats: number;
  openTerminals: number;
}

/** True for a released build ("3.28.1"); a dev build ("3.28.1-dev") or a checkout is never replaced. */
export const isPlainVersion = (v: string): boolean => releaseVersion(v) !== undefined && !/[^\d.]/.test(v);

/** Installs only a strictly newer, plain x.y.z release (never a downgrade or a reinstall) that is old enough and safe now. */
export function decideAutoUpdate(f: AutoFacts): AutoDecision {
  const wait = (why: AutoWait): AutoDecision => ({ act: "wait", why });
  if (!f.enabled) return wait("off");
  if (!f.supervised) return wait("not-supervised");
  if (!f.installable || !isPlainVersion(f.current)) return wait("not-installable");
  if (f.latestTag === null) return wait("check-failed");
  const version = releaseVersion(f.latestTag);
  if (!version || compareVersions(version, f.current) <= 0) return wait("up-to-date");
  // Before the soak: a held-back version must not be downloaded ahead either.
  if (f.failed.includes(version)) return wait("failed-before");
  if (f.publishedAt === null || f.now - f.publishedAt < SOAK_MS) return wait("soak");
  if (f.busyChats > 0) return wait("busy");
  if (f.openTerminals > 0) return wait("terminals");
  return { act: "install", version };
}

/** What the tick remembers between runs and tells the notice (update.notice.ts): which run was ours, what failed, how long it waited. */
export interface AutoMarker {
  /** Version the last automatic run installs; "" before any. */
  version: string;
  /** Pid of that run's helper (update-run.json carries the same); 0 until known. */
  pid: number;
  startedAt: number;
  /** The run's end was told to the owner. */
  announced?: boolean;
  /** Since when a ready release waits on busy chats or open terminals. */
  waitingSince?: number;
  waitingVersion?: string;
  waitNotified?: boolean;
  failed?: string[];
  /** Versions the owner went back from; each is in `failed` too. */
  left?: string[];
  /** The version whose failure before the swap (no network, a bad download) was told; it is tried again. */
  failTold?: string;
}

export const autoMarkerPath = () => join(appDir(), "run", "auto-update.json");

export const emptyMarker = (): AutoMarker => ({ version: "", pid: 0, startedAt: 0, left: [] });

const versions = (list: unknown): string[] => (Array.isArray(list) ? list.filter((v): v is string => typeof v === "string") : []);

/** The marker, or an empty one when none (or an unreadable one) exists: a lost marker only means a retry. */
export function readMarker(path: string = autoMarkerPath()): AutoMarker {
  try {
    const m = JSON.parse(readFileSync(path, "utf8")) as Partial<AutoMarker>;
    return { ...emptyMarker(), ...m, failed: versions(m.failed), left: versions(m.left) };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") console.error(`update: ignoring unreadable ${path}: ${(err as Error).message}`);
    return emptyMarker();
  }
}

/** Writes the marker (0600, through a temp file). */
export const writeMarker = (m: AutoMarker, path: string = autoMarkerPath()): void => writeStateFile(path, JSON.stringify(m));
