import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { release } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { appDir, home } from "../app.paths.ts";
import { withConfigLock } from "../config/config.apply.ts";
import { loadConfig, saveConfig } from "../config/config.store.ts";
import { signBundle } from "../install/sign.local.ts";
import { ensurePrivateDir, writePrivateFile } from "../mod/mod.state.ts";
import { type Ran, runTool } from "../secrets/secrets.run.ts";
import { isSupervised } from "../service/service.units.ts";
import { withFileLock } from "../storage/file.lock.ts";
import { HELPER_FILES, type HelperBundle, readBundle, writeApp } from "./desktop.bundle.ts";
import type { Which } from "./desktop.types.ts";
import { DESKTOP_NAME } from "./desktop.name.ts";

// Installs and removes the Desktop helper app and its LaunchAgent (docs/plans/desktop-build-t2081.md, sections 2 and 12).
// The app has strong macOS permissions: a failed first install leaves nothing, a failed update keeps the old helper.

export const DESKTOP_BUNDLE_ID = "com.makuro.claude-manager.desktop";
export const DESKTOP_LABEL = "dev.claude-manager.desktop";
/** Folder the compiled macOS binary embeds the helper under (scripts/build.ts). */
export const HELPER_EMBED_DIR = "desktop-helper";
export { HELPER_FILES };
// Full paths: the service's PATH has folders anyone may write to.
const LAUNCHCTL = "/bin/launchctl";
const TCCUTIL = "/usr/bin/tccutil";
const MIN_DARWIN = 23; // macOS 14: SCScreenshotManager does not exist before it
const TOOL_TIMEOUT_MS = 20_000;
/** A booted-out job ends after launchctl has returned; bootstrap fails until it has. */
const BOOTSTRAP_TRIES = 10;
const BOOTSTRAP_WAIT_MS = 300;
const LOCK_WAIT_MS = 120_000;
const LOCK_STALE_MS = 240_000;
const NOT_LOADED = new Set([0, 3, 113]);
const SERVICES: Record<Which, string> = { ax: "Accessibility", screen: "ScreenCapture" };
/** tccutil's answer for a bundle id macOS does not know: nothing to reset, unless Desktop was installed here. */
const UNKNOWN_BUNDLE = /No such bundle identifier/i;

export const desktopAppPath = (userHome: string = home()) => join(userHome, "Applications", "claude-manager", "claude-manager.app");
export const desktopPlistPath = (userHome: string = home()) => join(userHome, "Library", "LaunchAgents", `${DESKTOP_LABEL}.plist`);
export const desktopSocketPath = () => join(appDir(), "desktop", "helper.sock");
const seenPath = () => join(appDir(), "desktop", "seen");
const resetLeftPath = () => join(appDir(), "desktop", "reset-left");
// An update is made and signed in `.new`; the running app waits in `.old` until the new one runs.
const stagedApp = (userHome: string) => join(dirname(desktopAppPath(userHome)), ".new", "claude-manager.app");
const keptApp = (userHome: string) => join(dirname(desktopAppPath(userHome)), ".old", "claude-manager.app");

/** Every step that reaches outside this process; tests replace all of it. */
export interface DesktopDeps {
  platform: string;
  osRelease: string; // Darwin release: "23.0.0" is macOS 14
  home: string;
  uid: number;
  supervised: boolean; // this process is the service's dashboard; the helper accepts no other
  /** Folder holding the helper files to install. */
  bundle: string;
  run: (cmd: string[]) => Promise<Ran>;
  sign: (app: string, identifier: string) => Promise<void>;
  write: (path: string, data: string | Uint8Array, mode: number) => void;
  sleep: (ms: number) => Promise<void>;
}

export const defaultDesktopDeps = (): DesktopDeps => ({
  platform: process.platform,
  osRelease: release(),
  home: home(),
  uid: process.getuid?.() ?? 0,
  supervised: isSupervised(),
  bundle: Bun.isStandaloneExecutable ? join(import.meta.dir, HELPER_EMBED_DIR) : fileURLToPath(new URL("../../native/desktop/bin", import.meta.url)),
  run: (cmd) => runTool(cmd, "", TOOL_TIMEOUT_MS),
  sign: (app, identifier) => signBundle(app, identifier),
  write: (path, data, mode) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data, { mode });
  },
  sleep: (ms) => Bun.sleep(ms),
});

export type EnableResult = { ok: true } | { ok: false; why: "unsupported" | "no-service" | "sign" | "reset" | "start"; detail: string };
export type DisableResult = { ok: true } | { ok: false; why: "reset-failed" };

export const desktopSupported = (platform: string = process.platform, osRelease: string = release()) =>
  platform === "darwin" && Number(osRelease.split(".")[0]) >= MIN_DARWIN;

const text = (e: unknown) => (e instanceof Error ? e.message : String(e));
const domain = (d: DesktopDeps) => `gui/${d.uid}`;
const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** No RunAtLoad or KeepAlive: connecting to the socket is what starts the helper. */
export function desktopPlist(program: string, socket: string = desktopSocketPath()): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${DESKTOP_LABEL}</string>
  <key>ProgramArguments</key><array><string>${xml(program)}</string></array>
  <key>ThrottleInterval</key><integer>1</integer>
  <key>ProcessType</key><string>Interactive</string>
  <key>Sockets</key><dict><key>main</key><dict>
    <key>SockPathName</key><string>${xml(socket)}</string>
    <key>SockPathMode</key><integer>384</integer>
  </dict></dict>
</dict></plist>
`;
}

/** The helper version of the installed app; null when there is none. */
export function installedHelperVersion(userHome: string = home()): string | null {
  const path = join(desktopAppPath(userHome), "Contents", "Resources", "version");
  return existsSync(path) ? readFileSync(path, "utf8").trim() : null;
}

const isEnabled = async () => (await loadConfig()).desktop?.enabled === true;

async function setEnabled(enabled: boolean): Promise<void> {
  await withConfigLock(async () => {
    const config = await loadConfig();
    if ((config.desktop?.enabled === true) !== enabled) await saveConfig({ ...config, desktop: { ...config.desktop, enabled } });
  });
}

/** Whether the app, its plist, a failed reset or config.json says Desktop is or was on this Mac. */
async function installedHere(userHome: string): Promise<boolean> {
  return existsSync(desktopAppPath(userHome)) || existsSync(desktopPlistPath(userHome)) || resetLeft().length > 0
    // A broken config.json must not stop an uninstall; the files above are what matters then.
    || (await isEnabled().catch((err: unknown) => (console.error(`desktop: cannot read the config: ${text(err)}`), false)));
}

function drop(path: string): string | null {
  try {
    rmSync(path, { recursive: true, force: true });
    return null;
  } catch (err) {
    return `${path} could not be deleted: ${text(err)}`;
  }
}

/** The permissions macOS kept after a failed reset; a marker that cannot be read counts as both. */
export function resetLeft(): Which[] {
  const both: Which[] = ["ax", "screen"];
  try {
    const kept: unknown = JSON.parse(readFileSync(resetLeftPath(), "utf8"));
    return Array.isArray(kept) && kept.length && kept.every((w) => both.includes(w)) ? kept : both;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "ENOENT" ? [] : both;
  }
}

/** Keeps what is left for the next try, also over a restart; null when done, else what went wrong. */
function keepResetLeft(kept: Which[]): string | null {
  if (!kept.length) return drop(resetLeftPath());
  try {
    writePrivateFile(resetLeftPath(), JSON.stringify(kept));
    return null;
  } catch (err) {
    return `the permissions macOS kept (${kept.join(", ")}) could not be noted: ${text(err)}`;
  }
}

/**
 * `tccutil reset` of one permission for the helper; null when done, else what went wrong. macOS only knows the bundle id
 * while the app is there, so an installed helper whose app is gone is put back for the second try, then taken away.
 */
async function resetOne(which: Which, d: DesktopDeps, here: boolean): Promise<string | null> {
  const cmd = [TCCUTIL, "reset", SERVICES[which], DESKTOP_BUNDLE_ID];
  const app = desktopAppPath(d.home);
  let putBack = false;
  try {
    let r = await d.run(cmd);
    if (r.code !== 0 && UNKNOWN_BUNDLE.test(r.err)) {
      if (!here) return null;
      if (!existsSync(app)) {
        const helper = await readBundle(d.bundle);
        putBack = true;
        writeApp(d.write, app, helper);
      }
      r = await d.run(cmd);
    }
    return r.code === 0 ? null : `${cmd.join(" ")}: exit ${r.code}: ${r.err.trim()}`;
  } catch (err) {
    return `${cmd.join(" ")}: ${text(err)}`;
  } finally {
    const left = putBack ? drop(app) : null;
    if (left) console.error(`desktop: ${left}`);
  }
}

/** Removes one macOS permission of the helper (the page's [Put it right]); false when it failed. */
export async function resetGrant(which: Which, d: DesktopDeps = defaultDesktopDeps()): Promise<boolean> {
  if (d.platform !== "darwin") return false;
  const failed = await locked(async () => resetOne(which, d, await installedHere(d.home))).catch(text);
  if (failed) console.error(`desktop: ${failed}`);
  return !failed;
}

async function bootout(d: DesktopDeps): Promise<string | null> {
  try {
    const r = await d.run([LAUNCHCTL, "bootout", `${domain(d)}/${DESKTOP_LABEL}`]);
    return NOT_LOADED.has(r.code) ? null : `the helper's LaunchAgent ${DESKTOP_LABEL} may still be loaded (launchctl bootout: exit ${r.code}: ${r.err.trim()})`;
  } catch (err) {
    return `the helper's LaunchAgent ${DESKTOP_LABEL} may still be loaded (${text(err)})`;
  }
}

async function bootstrap(d: DesktopDeps): Promise<void> {
  ensurePrivateDir(dirname(desktopSocketPath()));
  let last: Ran | undefined;
  for (let i = 0; i < BOOTSTRAP_TRIES; i++) {
    if (i) await d.sleep(BOOTSTRAP_WAIT_MS);
    last = await d.run([LAUNCHCTL, "bootstrap", domain(d), desktopPlistPath(d.home)]);
    if (last.code === 0) return;
  }
  throw new Error(`launchctl bootstrap ${DESKTOP_LABEL}: exit ${last!.code}: ${last!.err.trim()}`);
}

async function ensureLoaded(d: DesktopDeps): Promise<void> {
  if ((await d.run([LAUNCHCTL, "print", `${domain(d)}/${DESKTOP_LABEL}`])).code !== 0) await bootstrap(d);
}

/** Takes everything off this Mac and turns the feature off. Never throws: what it could not do is in `left`. */
async function teardown(d: DesktopDeps, here: boolean): Promise<{ resetFailed: boolean; left: string[] }> {
  const left: string[] = [];
  const note = (s: string | null) => void (s && left.push(s));
  note(await bootout(d));
  const kept: Which[] = [];
  for (const which of ["ax", "screen"] as const) {
    const failed = await resetOne(which, d, here);
    if (failed) kept.push(which);
    note(failed);
  }
  note(keepResetLeft(kept)); // before the app goes: with neither, the next try would see "never installed"
  const app = desktopAppPath(d.home);
  const paths = [app, dirname(stagedApp(d.home)), dirname(keptApp(d.home)), desktopPlistPath(d.home), desktopSocketPath(), seenPath()];
  paths.forEach((path) => note(drop(path)));
  try {
    const folder = dirname(app);
    if (existsSync(folder) && !readdirSync(folder).length) rmdirSync(folder);
  } catch (err) {
    note(`${dirname(app)} could not be deleted: ${text(err)}`);
  }
  try {
    await setEnabled(false);
  } catch (err) {
    note(`${DESKTOP_NAME} could not be turned off in config.json: ${text(err)}`);
  }
  return { resetFailed: kept.length > 0, left };
}

/** One install or removal at a time, across processes. */
const locked = <T>(fn: () => Promise<T>) =>
  withFileLock(join(appDir(), "desktop", "install.lock"), fn, { timeoutMs: LOCK_WAIT_MS, staleMs: LOCK_STALE_MS });

/** After a failed update: the old app back in place (when it was moved) and its service running; null, or why not. */
async function restore(d: DesktopDeps, moved: boolean, plist: string): Promise<string | null> {
  const app = desktopAppPath(d.home);
  const path = desktopPlistPath(d.home);
  try {
    if (moved) {
      rmSync(app, { recursive: true, force: true });
      renameSync(keptApp(d.home), app);
    }
    if (!existsSync(path) || readFileSync(path, "utf8") !== plist) d.write(path, plist, 0o644);
    await ensureLoaded(d);
    return null;
  } catch (err) {
    return `the old helper could not be put back: ${text(err)}`;
  }
}

async function install(d: DesktopDeps): Promise<EnableResult> {
  let helper: HelperBundle;
  try {
    helper = await readBundle(d.bundle);
  } catch (err) {
    return { ok: false, why: "sign", detail: text(err) };
  }
  const app = desktopAppPath(d.home);
  const next = stagedApp(d.home);
  const old = keptApp(d.home);
  if (!existsSync(app) && existsSync(old)) renameSync(old, app); // a swap that was cut short
  const program = join(app, "Contents", "MacOS", helper.executable);
  const plistPath = desktopPlistPath(d.home);
  const plist = desktopPlist(program);
  const oldPlist = existsSync(plistPath) ? readFileSync(plistPath, "utf8") : null;
  const enabled = await isEnabled();
  const same = enabled && installedHelperVersion(d.home) === helper.version && existsSync(program) && oldPlist === plist;
  const update = enabled && existsSync(app);
  const here = await installedHere(d.home);
  let why: "sign" | "reset" | "start" = "start";
  let stopped = false;
  let moved = false;
  try {
    if (same) {
      await ensureLoaded(d);
      return { ok: true };
    }
    // An update keeps the permissions (same signing identity); anything else starts with none.
    if (!enabled) {
      why = "reset";
      const failed = (await resetOne("ax", d, here)) ?? (await resetOne("screen", d, here));
      if (failed) throw new Error(failed);
    }
    why = "sign";
    rmSync(next, { recursive: true, force: true });
    writeApp(d.write, next, helper);
    await d.sign(next, DESKTOP_BUNDLE_ID);
    why = "start";
    stopped = true;
    const stuck = await bootout(d);
    if (stuck) throw new Error(stuck);
    if (existsSync(app)) {
      rmSync(old, { recursive: true, force: true });
      mkdirSync(dirname(old), { recursive: true });
      renameSync(app, old);
      moved = true;
    }
    renameSync(next, app);
    d.write(plistPath, plist, 0o644);
    await bootstrap(d);
    await setEnabled(true);
    for (const path of [dirname(next), dirname(old)]) {
      const left = drop(path);
      if (left) console.error(`desktop: ${left}`);
    }
    return { ok: true };
  } catch (err) {
    if (!update) {
      const { left } = await teardown(d, here);
      return { ok: false, why, detail: [text(err), ...left].join("; ") };
    }
    const failed = [drop(dirname(next)), stopped ? await restore(d, moved, oldPlist ?? plist) : null];
    const detail = [text(err), ...failed.filter(Boolean)].join("; ");
    console.error(`desktop: the update failed (${detail})`);
    return { ok: false, why, detail };
  }
}

/** Installs, signs and loads the helper, then turns the feature on. Also replaces a helper of another version. */
export async function enableDesktop(d: DesktopDeps = defaultDesktopDeps()): Promise<EnableResult> {
  if (!desktopSupported(d.platform, d.osRelease)) return { ok: false, why: "unsupported", detail: `${DESKTOP_NAME} needs macOS 14 or newer` };
  if (!d.supervised) return { ok: false, why: "no-service", detail: 'the dashboard is not running as a service; run "claude-manager service install"' };
  try {
    return await locked(async () => {
      const r = await install(d);
      const left = r.ok ? keepResetLeft([]) : null;
      if (left) console.error(`desktop: ${left}`);
      return r;
    });
  } catch (err) {
    return { ok: false, why: "start", detail: text(err) };
  }
}

/** Stops and removes the helper and both its permissions. The feature is off afterwards, also when a reset fails. */
export async function disableDesktop(d: DesktopDeps = defaultDesktopDeps()): Promise<DisableResult> {
  if (d.platform !== "darwin") {
    await setEnabled(false);
    return { ok: true };
  }
  const { resetFailed, left } = await locked(async () => teardown(d, await installedHere(d.home)));
  if (left.length) console.error(`desktop: ${left.join("; ")}`);
  if (resetFailed) return { ok: false, why: "reset-failed" };
  if (left.length) throw new Error(`${DESKTOP_NAME} was not removed completely: ${left.join("; ")}`);
  return { ok: true };
}

/** For uninstall: removes Desktop if any of it is there. Never throws; returns what is left behind. */
export async function removeDesktop(d: DesktopDeps = defaultDesktopDeps()): Promise<string[]> {
  if (d.platform !== "darwin") return [];
  try {
    if (await installedHere(d.home)) return (await locked(() => teardown(d, true))).left;
    const left = drop(seenPath());
    return left ? [left] : [];
  } catch (err) {
    return [`the ${DESKTOP_NAME} helper could not be removed: ${text(err)}`];
  }
}

function axTrusted(): boolean {
  const { dlopen } = require("bun:ffi") as typeof import("bun:ffi");
  const lib = dlopen("/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices",{ AXIsProcessTrusted: { args: [], returns: "bool" } });
  try {
    return lib.symbols.AXIsProcessTrusted() as boolean;
  } finally {
    lib.close();
  }
}

/** Whether this process (the dashboard) still has its own Accessibility row, from an older setup; null = unknown. */
export function oldRowOn(platform: string = process.platform, trusted: () => boolean = axTrusted): boolean | null {
  if (platform !== "darwin") return null;
  try {
    return trusted();
  } catch (err) {
    console.error(`desktop: cannot read the dashboard's Accessibility state: ${text(err)}`);
    return null;
  }
}
