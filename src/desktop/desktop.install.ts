import { existsSync, mkdirSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { release } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { appDir, home } from "../app.paths.ts";
import { withConfigLock } from "../config/config.apply.ts";
import { loadConfig, saveConfig } from "../config/config.store.ts";
import { signBundle } from "../install/sign.local.ts";
import { ensurePrivateDir } from "../mod/mod.state.ts";
import { type Ran, runTool } from "../secrets/secrets.run.ts";
import { isSupervised } from "../service/service.units.ts";
import { withFileLock } from "../storage/file.lock.ts";
import type { Which } from "./desktop.types.ts";

// Installs and removes the Desktop helper app and its LaunchAgent (docs/plans/desktop-build-t2081.md, section 2).
// The app has strong macOS permissions, so a half install is never left behind: any failure removes all of it.

export const DESKTOP_BUNDLE_ID = "com.makuro.claude-manager.desktop";
export const DESKTOP_LABEL = "dev.claude-manager.desktop";
/** Folder the compiled macOS binary embeds the helper under (scripts/build.ts). */
export const HELPER_EMBED_DIR = "desktop-helper";
export const HELPER_FILES = ["helper", "Info.plist", "AppIcon.icns", "version"] as const;
const MIN_DARWIN = 23; // macOS 14: SCScreenshotManager does not exist before it
const TOOL_TIMEOUT_MS = 20_000;
/** A booted-out job ends after launchctl has returned; bootstrap fails until it has. */
const BOOTSTRAP_TRIES = 10;
const BOOTSTRAP_WAIT_MS = 300;
const LOCK_WAIT_MS = 120_000;
const LOCK_STALE_MS = 240_000;
const NOT_LOADED = new Set([0, 3, 113]);
const SERVICES: Record<Which, string> = { ax: "Accessibility", screen: "ScreenCapture" };
/** tccutil's answer for a bundle id macOS has never seen: there is nothing to reset. */
const UNKNOWN_BUNDLE = /No such bundle identifier/i;

export const desktopAppPath = (userHome: string = home()) => join(userHome, "Applications", "claude-manager", "claude-manager.app");
export const desktopPlistPath = (userHome: string = home()) => join(userHome, "Library", "LaunchAgents", `${DESKTOP_LABEL}.plist`);
export const desktopSocketPath = () => join(appDir(), "desktop", "helper.sock");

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

/** The helper files to install, read up front so a broken build changes nothing. */
async function readBundle(dir: string) {
  const files = new Map<(typeof HELPER_FILES)[number], Uint8Array>();
  for (const name of HELPER_FILES) {
    try {
      files.set(name, await Bun.file(join(dir, name)).bytes());
    } catch (err) {
      throw new Error(`the Desktop helper file ${join(dir, name)} cannot be read: ${text(err)}`, { cause: err });
    }
  }
  const info = new TextDecoder().decode(files.get("Info.plist"));
  const executable = /<key>CFBundleExecutable<\/key>\s*<string>([^<]+)<\/string>/.exec(info)?.[1] ?? "helper";
  return { files, executable, version: new TextDecoder().decode(files.get("version")).trim() };
}

const isEnabled = async () => (await loadConfig()).desktop?.enabled === true;

async function setEnabled(enabled: boolean): Promise<void> {
  await withConfigLock(async () => {
    const config = await loadConfig();
    if ((config.desktop?.enabled === true) !== enabled) await saveConfig({ ...config, desktop: { enabled } });
  });
}

/** `tccutil reset` of one permission for the helper; null when done, else what went wrong. */
async function resetOne(which: Which, d: DesktopDeps): Promise<string | null> {
  const what = `tccutil reset ${SERVICES[which]} ${DESKTOP_BUNDLE_ID}`;
  try {
    const r = await d.run(["tccutil", "reset", SERVICES[which], DESKTOP_BUNDLE_ID]);
    if (r.code === 0 || UNKNOWN_BUNDLE.test(r.err)) return null;
    return `${what}: exit ${r.code}: ${r.err.trim()}`;
  } catch (err) {
    return `${what}: ${text(err)}`;
  }
}

/** Removes one macOS permission of the helper (the page's [Put it right]); false when it failed. */
export async function resetGrant(which: Which, d: DesktopDeps = defaultDesktopDeps()): Promise<boolean> {
  if (d.platform !== "darwin") return false;
  const failed = await resetOne(which, d);
  if (failed) console.error(`desktop: ${failed}`);
  return !failed;
}

async function bootout(d: DesktopDeps): Promise<string | null> {
  try {
    const r = await d.run(["launchctl", "bootout", `${domain(d)}/${DESKTOP_LABEL}`]);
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
    last = await d.run(["launchctl", "bootstrap", domain(d), desktopPlistPath(d.home)]);
    if (last.code === 0) return;
  }
  throw new Error(`launchctl bootstrap ${DESKTOP_LABEL}: exit ${last!.code}: ${last!.err.trim()}`);
}

/** Takes everything off this Mac and turns the feature off. Never throws: what it could not do is in `left`. */
async function teardown(d: DesktopDeps): Promise<{ resetFailed: boolean; left: string[] }> {
  const left: string[] = [];
  const note = (s: string | null) => void (s && left.push(s));
  note(await bootout(d));
  const resets = [await resetOne("ax", d), await resetOne("screen", d)];
  resets.forEach(note);
  const app = desktopAppPath(d.home);
  for (const path of [app, desktopPlistPath(d.home), desktopSocketPath()]) {
    try {
      rmSync(path, { recursive: true, force: true });
    } catch (err) {
      note(`${path} could not be deleted: ${text(err)}`);
    }
  }
  try {
    const folder = dirname(app);
    if (existsSync(folder) && !readdirSync(folder).length) rmdirSync(folder);
  } catch (err) {
    note(`${dirname(app)} could not be deleted: ${text(err)}`);
  }
  try {
    await setEnabled(false);
  } catch (err) {
    note(`Desktop could not be turned off in config.json: ${text(err)}`);
  }
  return { resetFailed: resets.some(Boolean), left };
}

/** One install or removal at a time, across processes. */
const locked = <T>(fn: () => Promise<T>) =>
  withFileLock(join(appDir(), "desktop", "install.lock"), fn, { timeoutMs: LOCK_WAIT_MS, staleMs: LOCK_STALE_MS });

async function install(d: DesktopDeps): Promise<EnableResult> {
  const helper = await readBundle(d.bundle).catch((err: unknown) => text(err));
  if (typeof helper === "string") return { ok: false, why: "sign", detail: helper };
  const { files, executable, version } = helper;
  const app = desktopAppPath(d.home);
  const program = join(app, "Contents", "MacOS", executable);
  const plistPath = desktopPlistPath(d.home);
  const plist = desktopPlist(program);
  const enabled = await isEnabled();
  const same = enabled && installedHelperVersion(d.home) === version && existsSync(program) && existsSync(plistPath) && readFileSync(plistPath, "utf8") === plist;
  let why: "sign" | "reset" | "start" = "start";
  try {
    if (same) {
      if ((await d.run(["launchctl", "print", `${domain(d)}/${DESKTOP_LABEL}`])).code !== 0) await bootstrap(d);
      return { ok: true };
    }
    // An update keeps the permissions (same signing identity); anything else starts with none.
    if (!enabled) {
      why = "reset";
      const failed = (await resetOne("ax", d)) ?? (await resetOne("screen", d));
      if (failed) throw new Error(failed);
    }
    why = "start";
    const stuck = await bootout(d);
    if (stuck) throw new Error(stuck);
    why = "sign";
    rmSync(app, { recursive: true, force: true });
    const contents = join(app, "Contents");
    d.write(program, files.get("helper")!, 0o755);
    d.write(join(contents, "Info.plist"), files.get("Info.plist")!, 0o644);
    d.write(join(contents, "Resources", "AppIcon.icns"), files.get("AppIcon.icns")!, 0o644);
    d.write(join(contents, "Resources", "version"), files.get("version")!, 0o644);
    await d.sign(app, DESKTOP_BUNDLE_ID);
    why = "start";
    d.write(plistPath, plist, 0o644);
    await bootstrap(d);
    await setEnabled(true);
    return { ok: true };
  } catch (err) {
    const { left } = await teardown(d);
    return { ok: false, why, detail: [text(err), ...left].join("; ") };
  }
}

/** Installs, signs and loads the helper, then turns the feature on. Also replaces a helper of another version. */
export async function enableDesktop(d: DesktopDeps = defaultDesktopDeps()): Promise<EnableResult> {
  if (!desktopSupported(d.platform, d.osRelease)) return { ok: false, why: "unsupported", detail: "Desktop needs macOS 14 or newer" };
  if (!d.supervised) return { ok: false, why: "no-service", detail: 'the dashboard is not running as a service; run "claude-manager service install"' };
  try {
    return await locked(() => install(d));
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
  const { resetFailed, left } = await locked(() => teardown(d));
  if (left.length) console.error(`desktop: ${left.join("; ")}`);
  if (resetFailed) return { ok: false, why: "reset-failed" };
  if (left.length) throw new Error(`Desktop was not removed completely: ${left.join("; ")}`);
  return { ok: true };
}

/** For uninstall: removes Desktop if any of it is there. Never throws; returns what is left behind. */
export async function removeDesktop(d: DesktopDeps = defaultDesktopDeps()): Promise<string[]> {
  if (d.platform !== "darwin") return [];
  try {
    const present = existsSync(desktopAppPath(d.home)) || existsSync(desktopPlistPath(d.home))
      // A broken config.json must not stop an uninstall; the files above are what matters then.
      || (await isEnabled().catch((err: unknown) => (console.error(`desktop: cannot read the config: ${text(err)}`), false)));
    return present ? (await locked(() => teardown(d))).left : [];
  } catch (err) {
    return [`the Desktop helper could not be removed: ${text(err)}`];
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
