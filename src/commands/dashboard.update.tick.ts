import pkg from "../../package.json" with { type: "json" };
import { loadConfig } from "../config/config.store.ts";
import { busyChats } from "../host/host.busy.ts";
import { hostCall, HostDownError } from "../host/host.client.ts";
import type { RecActiveResult } from "../notes/notes.rec.types.ts";
import { RESTART_EXIT_CODE } from "../service/service.units.ts";
import { pendingDashboardUpdate } from "../server/dashboard.update.ts";
import { HOLD_MS, isHeld } from "../server/dashboard.update.hold.ts";
import { shells } from "../server/workspace.shells.ts";
import { realPath } from "../storage/path.real.ts";
import { type AutoDecision, type AutoFacts, type AutoMarker, type AutoWait, decideAutoUpdate, readMarker, writeMarker } from "../update/update.auto.ts";
import { prepareRelease } from "../update/update.prepared.ts";
import { probeUrlFor, realRunDeps, startUpdateRun, updateInstallable } from "../update/update.run.ts";
import { assetName, compareVersions, fetchLatestRelease, type LatestRelease } from "../update/update.service.ts";
import { probeVersion } from "../install/live.binary.ts";

/** First check 10 minutes after start, then every 30. */
export const UPDATE_FIRST_MS = 10 * 60_000;
export const UPDATE_INTERVAL_MS = 30 * 60_000;

export interface UpdateTickDeps {
  enabled: () => Promise<boolean>;
  supervised: boolean;
  installable: () => Promise<boolean>;
  latest: () => Promise<LatestRelease>;
  busyChats: () => Promise<number>;
  openTerminals: () => number;
  /** Starts the Update button's run; returns the helper's pid. */
  start: () => Promise<number>;
  /** Downloads a newer release ahead of its install (update.prepared.ts). */
  prepare: (tag: string) => Promise<void>;
  /** The version of the binary on disk when an install waits for a restart, else null. */
  installed: () => Promise<string | null>;
  readMarker: () => AutoMarker;
  writeMarker: (m: AutoMarker) => void;
  now: () => number;
  log: (line: string) => void;
  current: string;
}

/** Keeps `waitingSince` while the same ready release waits on chats or terminals; clears it otherwise. */
function trackWaiting(m: AutoMarker, d: AutoDecision, latestTag: string | null, now: number): AutoMarker {
  const waiting = d.act === "wait" && (d.why === "busy" || d.why === "terminals") && latestTag !== null;
  if (!waiting) {
    const { waitingSince: _s, waitingVersion: _v, waitNotified: _n, ...rest } = m;
    return rest;
  }
  const version = latestTag.replace(/^v/, "");
  return m.waitingVersion === version && m.waitingSince !== undefined ? m : { ...m, waitingSince: now, waitingVersion: version, waitNotified: false };
}

/** Reasons to wait that only come up for a newer release this copy can install: it is downloaded ahead meanwhile. */
const PREPARE_WHILE: readonly AutoWait[] = ["soak", "busy", "terminals"];

/** One check: installs by itself when decideAutoUpdate says so, else downloads a newer release ahead. Never throws. */
export async function updateTick(d: UpdateTickDeps): Promise<AutoDecision | null> {
  try {
    if (!(await d.enabled())) return { act: "wait", why: "off" };
    if (!d.supervised) return { act: "wait", why: "not-supervised" };
    let release: LatestRelease | null = null;
    try {
      release = await d.latest();
    } catch (err) {
      d.log(`auto-update: release check failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    const marker = d.readMarker();
    const facts: AutoFacts = {
      enabled: true, supervised: true, installable: await d.installable(), current: d.current,
      latestTag: release?.tag ?? null, publishedAt: release?.publishedAt ?? null, now: d.now(),
      failed: [...(marker.failed ?? []), ...(marker.left ?? [])], busyChats: await d.busyChats(), openTerminals: d.openTerminals(),
    };
    const decision = decideAutoUpdate(facts);
    const fresh = d.readMarker(); // read again: going back or a failed run may have held a version back meanwhile
    const next = trackWaiting(fresh, decision, facts.latestTag, d.now());
    if (decision.act === "install") {
      d.writeMarker({ ...next, version: decision.version, pid: 0, startedAt: d.now(), announced: false });
      const pid = await d.start();
      d.writeMarker({ ...d.readMarker(), pid });
      d.log(`auto-update: installing v${decision.version} (from v${d.current})`);
    } else {
      if (JSON.stringify(next) !== JSON.stringify(fresh)) d.writeMarker(next);
      if (facts.latestTag !== null && PREPARE_WHILE.includes(decision.why)) {
        const installed = await d.installed();
        if (installed === null || compareVersions(installed, facts.latestTag) < 0) await d.prepare(facts.latestTag);
      }
    }
    return decision;
  } catch (err) {
    d.log(`auto-update: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

/** How often a dashboard that install left running looks for a moment to restart itself. */
export const RESTART_CHECK_MS = 60_000;

export interface RestartTickDeps {
  /** Install updated this dashboard's binary and left it running (open terminals). */
  pending: () => boolean;
  uptimeMs: () => number;
  openTerminals: () => number;
  /** An open tab said a restart would cut something (server/dashboard.update.hold.ts). */
  held: () => boolean;
  recording: () => Promise<boolean>;
  restart: () => void;
  log: (line: string) => void;
}

/** Restarts for a waiting update when nothing would be cut; returns whether it did. Never throws. */
export async function restartTick(d: RestartTickDeps): Promise<boolean> {
  try {
    const unused = () => d.openTerminals() === 0 && !d.held();
    // A dashboard that just started has not heard from its tabs yet: they get HOLD_MS to speak up.
    if (!d.pending() || d.uptimeMs() < HOLD_MS || !unused() || (await d.recording())) return false;
    if (!unused()) return false; // a terminal or a tab came while the recording was asked about
    d.log("auto-update: nothing in use; restarting the dashboard on the new version");
    d.restart();
    return true;
  } catch (err) {
    d.log(`auto-update: dashboard restart check failed: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}

/** A note recording that runs or is paused. A host that is down records nothing. */
async function recordingActive(): Promise<boolean> {
  try {
    return (await hostCall<RecActiveResult>({ verb: "notes.rec.active", args: {} })).active !== null;
  } catch (err) {
    if (err instanceof HostDownError) return false;
    throw err;
  }
}

const RESTART_DEPS: RestartTickDeps = {
  pending: () => pendingDashboardUpdate() !== null,
  uptimeMs: () => process.uptime() * 1000,
  openTerminals: () => shells.openCount(),
  held: () => isHeld(),
  recording: recordingActive,
  restart: () => process.exit(RESTART_EXIT_CODE), // supervised only: the service starts it again (as service.api.ts does)
  log: (line) => console.log(line),
};

/** The real tick for a dashboard; null in read-only mode or when not supervised (nothing could restart it). */
export function startUpdateLoop(readOnly: boolean, supervised: boolean, bind: string | undefined, port: number): (() => void) | null {
  if (readOnly || !supervised) return null;
  const deps: UpdateTickDeps = {
    enabled: async () => (await loadConfig()).autoUpdate !== false,
    supervised,
    installable: async () => (await updateInstallable()).ok,
    latest: () => fetchLatestRelease(),
    // A host that is down has no chats; an unreadable answer must not install over a working chat, so it throws into the tick's catch.
    busyChats: async () => (await busyChats()).length,
    openTerminals: () => shells.openCount(),
    start: async () => (await startUpdateRun(probeUrlFor(bind, port), realRunDeps(supervised))).pid,
    prepare: (tag) => prepareRelease(tag, assetName(), realPath(process.execPath), undefined, (line) => console.log(line)),
    installed: async () => (pendingDashboardUpdate() ? probeVersion(realPath(process.execPath)) : null),
    readMarker: () => readMarker(),
    writeMarker: (m) => writeMarker(m),
    now: Date.now,
    log: (line) => console.log(line),
    current: pkg.version,
  };
  let timer: ReturnType<typeof setInterval> | undefined;
  const first = setTimeout(() => {
    void updateTick(deps);
    timer = setInterval(() => void updateTick(deps), UPDATE_INTERVAL_MS);
    timer.unref();
  }, UPDATE_FIRST_MS);
  first.unref();
  // Also with autoUpdate off: an update the owner installed himself is finished the same way.
  const restarts = setInterval(() => void restartTick(RESTART_DEPS), RESTART_CHECK_MS);
  restarts.unref();
  return () => {
    clearInterval(restarts);
    clearTimeout(first);
    if (timer) clearInterval(timer);
  };
}
