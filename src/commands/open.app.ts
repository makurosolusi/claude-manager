import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { findAppPath, macDefaultBrowser } from "./remotes.browser.ts";

// How `claude-manager open --app` shows the dashboard outside the browser: the installed web app when there is one, else a window without
// browser bars (`--app=` of Chrome, Edge or Brave), else the normal browser. It only looks at files; nothing here opens or installs anything.

/** `browser` = neither an installed app nor a browser that can do it; `why` says so. */
export type AppWay = { way: "installed" | "window"; argv: string[] } | { way: "browser"; why: string; argv?: undefined };

/** What the search reads; tests pass their own. */
export interface AppIo {
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  home: string;
  /** Names in a folder; empty when there is none. */
  list: (dir: string) => string[];
  /** A property list or shortcut as text; null when it cannot be read. */
  read: (path: string) => string | null;
  exists: (path: string) => boolean;
  which: (name: string) => string | null;
  /** The macOS app with this bundle id. */
  findApp: (bundleId: string) => string | null;
  defaultBrowser: () => Promise<string>;
}

const NO_BROWSER = "No Chrome, Edge or Brave here to open a window without browser bars; opened in your browser.";
const MAC_BROWSERS = ["com.google.chrome", "com.microsoft.edgemac", "com.brave.browser"];
const WIN_BROWSERS = [["Google", "Chrome", "Application", "chrome.exe"], ["Microsoft", "Edge", "Application", "msedge.exe"], ["BraveSoftware", "Brave-Browser", "Application", "brave.exe"]];
const LINUX_BROWSERS = ["google-chrome-stable", "google-chrome", "microsoft-edge", "microsoft-edge-stable", "brave-browser", "chromium", "chromium-browser"];
const SAFARI_WEB_APP = "com.apple.Safari.WebApp";
/** Bytes of the hash Chromium keeps for an app id. */
const APP_ID_BYTES = 16;
const PLUTIL_TIMEOUT_MS = 2_000;

const sha256 = (data: string | Uint8Array): Buffer => createHash("sha256").update(data).digest();

/** The id Chromium gives the app installed from `url` (the manifest's `id`, "/", on that address): a hash of its hash, written with the letters a to p. */
export const appIdOf = (url: string): string =>
  [...sha256(sha256(url)).subarray(0, APP_ID_BYTES).toString("hex")].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join("");

function listDir(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch (err) {
    if (["ENOENT", "ENOTDIR"].includes((err as NodeJS.ErrnoException).code ?? "")) return [];
    console.error(`open --app: cannot look for the installed app in ${dir}: ${(err as Error).message}`);
    return [];
  }
}

/** macOS property lists can be binary; a Windows shortcut holds its arguments as UTF-16. */
function readText(path: string): string | null {
  if (path.endsWith(".plist")) {
    const r = Bun.spawnSync(["plutil", "-convert", "xml1", "-o", "-", path], { stdout: "pipe", stderr: "ignore", stdin: "ignore", timeout: PLUTIL_TIMEOUT_MS });
    return r.exitCode === 0 ? r.stdout.toString() : null;
  }
  try {
    const bytes = readFileSync(path);
    // Both byte positions: the text may start at an odd offset.
    return bytes.toString("utf16le") + bytes.subarray(1).toString("utf16le");
  } catch (err) {
    console.error(`open --app: cannot read ${path}: ${(err as Error).message}`);
    return null;
  }
}

const machine = (): AppIo => ({
  platform: process.platform, env: process.env, home: homedir(), list: listDir, read: readText, exists: existsSync, which: (n) => Bun.which(n),
  findApp: findAppPath, defaultBrowser: () => macDefaultBrowser(),
});

/** Chromium keeps its apps in "<Browser> Apps.localized", Safari beside them; both in the user's own Applications folder. */
function macInstalled(url: string, id: string, io: AppIo): string[] | null {
  const apps = posix.join(io.home, "Applications");
  const plist = (app: string) => io.read(posix.join(app, "Contents", "Info.plist")) ?? "";
  const bundles = (dir: string) => io.list(dir).filter((n) => n.endsWith(".app")).map((n) => posix.join(dir, n));
  const hit = io.list(apps).filter((n) => n.endsWith(" Apps.localized")).flatMap((n) => bundles(posix.join(apps, n))).find((app) => plist(app).includes(`.app.${id}`))
    ?? bundles(apps).find((app) => { const text = plist(app); return text.includes(SAFARI_WEB_APP) && text.includes(url); });
  return hit ? ["open", "-a", hit] : null;
}

async function macWindow(url: string, io: AppIo): Promise<string[] | null> {
  const first = await io.defaultBrowser().catch(() => null); // unknown: the usual order
  const order = first && MAC_BROWSERS.includes(first) ? [first, ...MAC_BROWSERS.filter((b) => b !== first)] : MAC_BROWSERS;
  for (const id of order) {
    const app = io.findApp(id);
    if (app) return ["open", "-na", app, "--args", `--app=${url}`];
  }
  return null;
}

/** The Start menu's shortcuts, one folder deep (Chrome and Brave keep a folder of their own, Edge does not). */
function winInstalled(id: string, io: AppIo): string[] | null {
  if (!io.env.APPDATA) return null;
  const programs = win32.join(io.env.APPDATA, "Microsoft", "Windows", "Start Menu", "Programs");
  const names = io.list(programs);
  const dirs = [programs, ...names.filter((n) => n.endsWith(" Apps")).map((n) => win32.join(programs, n))];
  const hit = dirs.flatMap((dir) => io.list(dir).filter((n) => n.toLowerCase().endsWith(".lnk")).map((n) => win32.join(dir, n))).find((f) => io.read(f)?.includes(`--app-id=${id}`));
  return hit ? ["explorer", hit] : null;
}

function winWindow(url: string, io: AppIo): string[] | null {
  const roots = [io.env.ProgramFiles, io.env["ProgramFiles(x86)"], io.env.LOCALAPPDATA].filter((r) => r !== undefined);
  const exe = WIN_BROWSERS.flatMap((parts) => roots.map((r) => win32.join(r, ...parts))).find(io.exists);
  return exe ? [exe, `--app=${url}`] : null;
}

function linuxInstalled(id: string, io: AppIo): string[] | null {
  const entry = io.list(posix.join(io.home, ".local", "share", "applications")).find((n) => n.includes(`-${id}-`) && n.endsWith(".desktop"));
  const launcher = entry && io.which("gtk-launch");
  return launcher ? [launcher, entry.slice(0, -".desktop".length)] : null;
}

function linuxWindow(url: string, io: AppIo): string[] | null {
  const exe = LINUX_BROWSERS.map(io.which).find((p) => p !== null);
  return exe ? [exe, `--app=${url}`] : null;
}

/** How to show `url` (the dashboard's address, with its slash) as an app on this computer. */
export async function appWay(url: string, io: AppIo = machine()): Promise<AppWay> {
  const id = appIdOf(url);
  const installed = io.platform === "darwin" ? macInstalled(url, id, io) : io.platform === "win32" ? winInstalled(id, io) : linuxInstalled(id, io);
  if (installed) return { way: "installed", argv: installed };
  const window = io.platform === "darwin" ? await macWindow(url, io) : io.platform === "win32" ? winWindow(url, io) : linuxWindow(url, io);
  return window ? { way: "window", argv: window } : { way: "browser", why: NO_BROWSER };
}

/** Starts it on its own. Not `hidden()`: on Windows that would hide the window it is meant to show. */
export const launch = (argv: string[]): void => Bun.spawn(argv, { stdio: ["ignore", "ignore", "ignore"], detached: true }).unref();
