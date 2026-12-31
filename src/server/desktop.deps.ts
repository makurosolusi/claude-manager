import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";
import { managersSettings } from "../config/config.managers.check.ts";
import { loadConfigSync } from "../config/config.store.ts";
import { auditDesktop, type DesktopAudit } from "../desktop/desktop.audit.ts";
import { findApp, type FoundApp } from "./desktop.apps.ts";
import { connectHelper, type Helper, type HelperEvent } from "../desktop/desktop.client.ts";
import { defaultDesktopDeps, desktopSupported, disableDesktop, type DisableResult, enableDesktop, type EnableResult, oldRowOn, resetGrant, resetLeft } from "../desktop/desktop.install.ts";
import { clearDesktopNote, writeDesktopNote } from "../desktop/desktop.note.ts";
import { neverApp, protectedApp } from "../desktop/desktop.programs.ts";
import type { Agent, DesktopNote, Which } from "../desktop/desktop.types.ts";
import { listWindows, type WindowId } from "../desktop/desktop.windows.ts";
import { personName } from "../host/manager.people.ts";
import { loadState } from "../host/host.state.ts";
import { type Lang, langOf } from "../lang/lang.ts";
import { writePrivateFile } from "../mod/mod.state.ts";
import { runTool } from "../secrets/secrets.run.ts";
import { isSupervised } from "../service/service.units.ts";
import { CENTRAL_NAME, isCentralRow } from "../web/lib/central.ts";

// Everything the Desktop broker does outside its own memory. Tests replace all of it; loading this file does nothing.

export interface BrokerDeps {
  now(): number;
  /** Calls `fn` every `ms` until the returned function is called. */
  every(ms: number, fn: () => void): () => void;
  /** Calls `fn` once after `ms`, unless the returned function was called before. */
  after(ms: number, fn: () => void): () => void;
  supported(): boolean;
  /** This process is the service's dashboard; the helper answers no other. */
  supervised(): boolean;
  /** The name the owner knows this agent by, else the sent one. Throws when the host's records cannot be read. */
  nameOf(agent: Agent): string;
  /** Throws when config.json cannot be read. */
  config(): { enabled: boolean; lang: Lang };
  connect(onEvent: (event: HelperEvent) => void): Promise<Helper>;
  /** The helper version this program carries; null when it carries none. */
  version(): string | null;
  enable(): Promise<EnableResult>;
  disable(): Promise<DisableResult>;
  resetGrant(which: Which): Promise<boolean>;
  /** Turning off left a permission in macOS, maybe before a restart. */
  resetLeft(): boolean;
  oldRowOn(): boolean | null;
  openPane(which: Which): Promise<void>;
  findApp(name: string): Promise<FoundApp>;
  /** Opens the app at this path, or brings it to the front. */
  openApp(path: string): Promise<void>;
  /** The ordinary windows, front to back; null when macOS cannot be asked. */
  windows(onScreen: boolean): WindowId[] | null;
  /** Throws when macOS cannot be asked. */
  isRunning(bundleId: string): Promise<boolean>;
  /** Asks the program to quit (SIGTERM). False: not sent. */
  endApp(pid: number, bundleId: string): boolean;
  audit(line: DesktopAudit): void;
  note: { write(n: DesktopNote): void; clear(): void };
  /** The Stop that outlives a restart. */
  stopped: { read(): boolean; write(): void; clear(): void };
  /** Deletes the window pictures `desktop see` saved for the agents. */
  dropPictures(): void;
}

const PANES: Record<Which, string> = { ax: "Privacy_Accessibility", screen: "Privacy_ScreenCapture" };
const OPEN_TIMEOUT_MS = 10_000;
const LSAPPINFO = "/usr/bin/lsappinfo";
/** A bundle id as macOS allows it; nothing else is passed on. */
const BUNDLE_ID = /^[A-Za-z0-9.-]+$/;
/** They can play sound or work without a window, so none left does not mean unused. */
const NOT_ENDED = new Set(["com.apple.finder", "com.apple.music", "com.apple.podcasts", "com.apple.quicktimeplayerx", "com.spotify.client", "org.videolan.vlc"]);
const stoppedPath = () => join(appDir(), "desktop", "stopped");

export const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export async function isRunning(bundleId: string): Promise<boolean> {
  if (!BUNDLE_ID.test(bundleId)) return false;
  const r = await runTool([LSAPPINFO, "find", `bundleid=${bundleId}`], "", OPEN_TIMEOUT_MS);
  if (r.code !== 0) throw new Error(`look for the running program ${bundleId}: exit ${r.code}: ${r.err.trim()}`);
  return r.out.includes("ASN:");
}

/** The bundle id of the running program with this pid; null when there is none or it cannot be read. */
function bundleOf(pid: number): string | null {
  const ask = (...args: string[]) => Bun.spawnSync([LSAPPINFO, ...args], { timeout: OPEN_TIMEOUT_MS }).stdout.toString().trim();
  const asn = ask("find", `pid=${pid}`);
  return asn ? (/="(.*)"$/.exec(ask("info", "-only", "bundleid", asn))?.[1] ?? null) : null;
}

/** `look` and `kill` are replaced by tests, so that none ends a real program. */
export function createEndApp(look = bundleOf, kill = (pid: number) => void process.kill(pid, "SIGTERM")) {
  return (pid: number, bundleId: string): boolean => {
    // 0 and below would signal a whole group.
    if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) return false;
    if (NOT_ENDED.has(bundleId.toLowerCase()) || protectedApp(bundleId, "") || neverApp(bundleId, "")) return false;
    try {
      if (look(pid) !== bundleId) return false;
      kill(pid);
      return true;
    } catch (err) {
      console.error(`desktop: end ${bundleId} (pid ${pid}): ${errorText(err)}`);
      return false;
    }
  };
}

export const realBrokerDeps = (): BrokerDeps => ({
  now: Date.now,
  every(ms, fn) {
    const timer = setInterval(fn, ms);
    timer.unref();
    return () => clearInterval(timer);
  },
  after(ms, fn) {
    const timer = setTimeout(fn, ms);
    return () => clearTimeout(timer);
  },
  supported: () => desktopSupported(),
  supervised: () => isSupervised(),
  nameOf(agent) {
    const record = loadState().managers.find((m) => m.id === agent.id);
    if (isCentralRow(record)) return CENTRAL_NAME;
    const call = record?.callName?.trim();
    return call ? personName(call) : agent.name;
  },
  config() {
    const config = loadConfigSync();
    return { enabled: config.desktop?.enabled === true, lang: langOf(managersSettings(config).settings.ownerLanguage) };
  },
  connect: (onEvent) => connectHelper(onEvent),
  version() {
    const path = join(defaultDesktopDeps().bundle, "version");
    return existsSync(path) ? readFileSync(path, "utf8").trim() : null;
  },
  enable: () => enableDesktop(),
  disable: () => disableDesktop(),
  resetGrant: (which) => resetGrant(which),
  resetLeft: () => resetLeft().length > 0,
  oldRowOn: () => oldRowOn(),
  async openPane(which) {
    const r = await runTool(["/usr/bin/open", `x-apple.systempreferences:com.apple.preference.security?${PANES[which]}`], "", OPEN_TIMEOUT_MS);
    if (r.code !== 0) throw new Error(`open System Settings at ${PANES[which]}: exit ${r.code}: ${r.err.trim()}`);
  },
  findApp: (name) => findApp(name),
  async openApp(path) {
    const r = await runTool(["/usr/bin/open", "-a", path], "", OPEN_TIMEOUT_MS);
    if (r.code !== 0) throw new Error(`open ${path}: exit ${r.code}: ${r.err.trim()}`);
  },
  windows: listWindows,
  isRunning,
  endApp: createEndApp(),
  audit(line) {
    const failed = auditDesktop(line);
    if (failed) console.error(failed);
  },
  note: { write: writeDesktopNote, clear: clearDesktopNote },
  stopped: {
    read: () => existsSync(stoppedPath()),
    write: () => writePrivateFile(stoppedPath(), ""),
    clear: () => rmSync(stoppedPath(), { force: true }),
  },
  dropPictures: () => rmSync(join(appDir(), "desktop", "seen"), { recursive: true, force: true }),
});
