import { existsSync, readdirSync } from "node:fs";
import { lookup } from "node:dns/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { dnsLabel, ipUrl, nameUrl } from "../nodes/remotes.label.ts";

// Which address `remotes open` hands the browser. Chrome and Firefox (84+) resolve *.localhost to loopback themselves;
// Safari asks the OS, and some macOS releases do not (macOS 15.6.1 does) (https://bugs.webkit.org/show_bug.cgi?id=160504,
// comments 19-20). So: the name when the OS resolves it or the default browser is Chromium/Firefox, else 127.0.0.1.

/** Fast path: bundle id prefixes of macOS browsers known to resolve *.localhost on their own (Chromium and Firefox families). */
const NAME_BROWSERS = [
  "com.google.chrome", "org.chromium.", "com.microsoft.edgemac", "com.brave.browser", "com.vivaldi.vivaldi",
  "com.operasoftware.opera", "company.thebrowser.", "org.mozilla.",
];
/** Where macOS keeps the per-scheme default apps (LSHandlers). */
const LS_PLIST = join("Library", "Preferences", "com.apple.LaunchServices", "com.apple.launchservices.secure.plist");
const SPAWN_TIMEOUT_MS = 3_000;
/** Budget for finding the default browser's app (Spotlight plus the folder scan). */
const FIND_APP_BUDGET_MS = 3_000;
/** How long `remotes open` waits for the OS to resolve <label>.localhost. */
const LOOKUP_TIMEOUT_MS = 1_000;
/** Safari's bundle id: what macOS uses when no http handler is set. */
const SAFARI = "com.apple.safari";
/** Folders searched for an app when Spotlight does not answer. */
const APP_DIRS = ["/Applications", join(homedir(), "Applications")];
/** Chromium's multi-process helper inside "<Name> Framework.framework" (Chrome, Brave, Edge, Arc, ego, ...). */
const CHROMIUM_HELPER = / Helper \(Renderer\)\.app$/;

/** Directory listing and existence, as engine detection reads an app bundle; tests replace them. */
export interface BundleFs { list: (dir: string) => string[]; exists: (path: string) => boolean }
const realFs: BundleFs = {
  list: (dir) => { try { return readdirSync(dir); } catch (err) { if ((err as NodeJS.ErrnoException).code === "ENOENT") return []; throw new Error(`cannot list ${dir}: ${(err as Error).message}`); } },
  exists: existsSync,
};

/** Seams for tests: the OS name lookup, the default http browser's bundle id, its app path, the bundle reader and the platform. */
export interface BrowserProbe {
  resolves?: (host: string) => Promise<boolean>;
  defaultBrowser?: () => Promise<string>;
  findApp?: (bundleId: string) => string | null;
  fs?: BundleFs;
  platform?: string;
}

/** Which engine an app bundle runs: Firefox (Contents/MacOS/XUL), Chromium (a framework with a "Helper (Renderer)" app) or other (Safari and other WebKit). */
export function bundleEngine(app: string, fs: BundleFs = realFs): "chromium" | "firefox" | "other" {
  if (fs.exists(join(app, "Contents", "MacOS", "XUL"))) return "firefox";
  const fw = join(app, "Contents", "Frameworks");
  for (const f of fs.list(fw).filter((n) => n.endsWith(" Framework.framework"))) {
    if (fs.list(join(fw, f, "Helpers")).some((h) => CHROMIUM_HELPER.test(h))) return "chromium";
  }
  return "other";
}

const run = (argv: string[], timeout: number) => {
  const r = Bun.spawnSync(argv, { stdout: "pipe", stderr: "ignore", stdin: "ignore", timeout });
  return r.exitCode === 0 ? r.stdout.toString().trim() : null;
};

/** The app with `bundleId`: Spotlight first, then a scan of the Applications folders, all within FIND_APP_BUDGET_MS; null when not found in time. */
export function findAppPath(bundleId: string): string | null {
  if (!/^[a-z0-9.-]+$/i.test(bundleId)) return null; // only plain ids go into the Spotlight query
  const deadline = performance.now() + FIND_APP_BUDGET_MS;
  const left = () => Math.max(0, Math.round(deadline - performance.now()));
  const hit = run(["mdfind", `kMDItemCFBundleIdentifier ==[c] '${bundleId}'`], left())?.split("\n").find((l) => l.endsWith(".app"));
  if (hit) return hit;
  for (const dir of APP_DIRS) {
    for (const name of realFs.list(dir).filter((n) => n.endsWith(".app"))) {
      if (left() === 0) return null;
      const app = join(dir, name);
      if (run(["plutil", "-extract", "CFBundleIdentifier", "raw", "-o", "-", join(app, "Contents", "Info.plist")], left())?.toLowerCase() === bundleId.toLowerCase()) return app;
    }
  }
  return null;
}

/** A bundle id known to resolve *.localhost itself (fast path, no disk access). */
const knownNameBrowser = (bundleId: string) => NAME_BROWSERS.some((b) => bundleId.startsWith(b));

/** True when the browser with `bundleId` resolves *.localhost itself: a known id, never Safari, else a Chromium or Firefox bundle. */
export function browserResolvesNames(bundleId: string, p: Pick<BrowserProbe, "findApp" | "fs"> = {}): boolean {
  if (knownNameBrowser(bundleId)) return true;
  if (bundleId === SAFARI) return false;
  const app = (p.findApp ?? findAppPath)(bundleId);
  return app !== null && bundleEngine(app, p.fs) !== "other";
}

/** True when the OS resolver maps `host` to loopback only. */
export async function osResolvesLoopback(host: string): Promise<boolean> {
  try {
    const addrs = await lookup(host, { all: true });
    return addrs.length > 0 && addrs.every((a) => a.address === "::1" || a.address.startsWith("127."));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOTFOUND") return false;
    throw new Error(`cannot look up ${host}: ${(err as Error).message}`);
  }
}

/** The macOS default http handler's bundle id (lowercase); Safari when none is set. Throws when the preferences cannot be read. */
export async function macDefaultBrowser(home = homedir()): Promise<string> {
  const path = join(home, LS_PLIST);
  if (!(await Bun.file(path).exists())) return SAFARI;
  const proc = Bun.spawn(["plutil", "-convert", "json", "-o", "-", path], { stdout: "pipe", stderr: "pipe", stdin: "ignore", timeout: SPAWN_TIMEOUT_MS });
  const [text, errText, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  // plutil writes its error to stdout; only the first line is kept (it names the file, nothing else).
  if (code !== 0) throw new Error(`cannot read the default browser (plutil exit ${code}: ${(errText || text).split("\n")[0]!.trim()})`);
  const handlers = (JSON.parse(text) as { LSHandlers?: { LSHandlerURLScheme?: string; LSHandlerRoleAll?: string }[] }).LSHandlers ?? [];
  return (handlers.find((h) => h.LSHandlerURLScheme === "http")?.LSHandlerRoleAll ?? SAFARI).toLowerCase();
}

/** True when the OS resolves `host` to loopback within LOOKUP_TIMEOUT_MS; a slow resolver counts as no. */
async function resolvesSoon(host: string, resolves: (host: string) => Promise<boolean>): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), LOOKUP_TIMEOUT_MS); });
  try {
    return await Promise.race([resolves(host), late]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The address `remotes open` should use for a tunnel, and why when it is the 127.0.0.1 fallback. Order: the remote must have accepted
 * its label; on macOS a known Chromium/Firefox id answers at once; then the OS lookup (1 s); then the default browser's bundle.
 * Any failure on the way (preferences, Spotlight, lookup) opens 127.0.0.1 with the cause.
 */
export async function openUrl(r: { name: string; localPort: number; localhostNames: boolean; label: string | null }, p: BrowserProbe = {}): Promise<{ url: string; note: string | null }> {
  const ip = (why: string) => ({ url: ipUrl(r.localPort), note: `opening 127.0.0.1: ${why}` });
  if (!r.localhostNames || !r.label) return ip(`update claude-manager on ${r.name} to use ${r.label ?? dnsLabel(r.name)}.localhost`);
  const host = `${r.label}.localhost`;
  const byName = { url: nameUrl(r.label, r.localPort), note: null };
  const mac = (p.platform ?? process.platform) === "darwin";
  try {
    const id = mac ? await (p.defaultBrowser ?? macDefaultBrowser)() : null;
    if (id !== null && knownNameBrowser(id)) return byName;
    if (await resolvesSoon(host, p.resolves ?? osResolvesLoopback)) return byName;
    if (id === null) return ip(`this system does not resolve ${host}`);
    if (id !== SAFARI && browserResolvesNames(id, p)) return byName;
    return ip(`this Mac does not resolve ${host} and the default browser (${id}) relies on it (Safari on a Mac whose resolver lacks *.localhost)`);
  } catch (err) {
    return ip((err as Error).message);
  }
}
