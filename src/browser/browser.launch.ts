import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { adBlockArg } from "./browser.adblock.ts";
import { agentBrowserConfigPath, browserDir, sessionId } from "./browser.paths.ts";
import type { ChromeInfo, LaunchOpts, StartedBy, Stealth } from "./browser.types.ts";

/** Chrome flag that hides navigator.webdriver's automation hint. */
export const AUTOMATION_FLAG = "--disable-blink-features=AutomationControlled";
/** Window size for headless runs. */
export const HEADLESS_WINDOW = "--window-size=1440,900";
/** Headless Chrome reports an 800x600 screen; this makes it report 1440x900 like a real display (spike S1). */
export const HEADLESS_SCREEN = "--screen-info={0,0 1440x900 workAreaTop=25}";
/** Lets a page start its sound without a click. */
export const AUTOPLAY_FLAG = "--autoplay-policy=no-user-gesture-required";
/**
 * For a browser without a window: about 20 % less memory, half the idle processor. Chrome obeys only the last
 * --disable-features, so ours repeats agent-browser's Translate. Not --enable-low-end-device-mode: a page then gets 259 MB and crashes.
 */
export const LEAN_FLAGS: readonly string[] = ["--disable-extensions", "--disable-component-extensions-with-background-pages", "--disable-features=Translate,SpareRendererForSitePerProcess"];
const ENV_PREFIX = "AGENT_BROWSER_";
/** Where the daemon keeps its <session>.pid, .sock, .lock and .target files (set by us, with STREAM_SIZE_ENV). */
export const SOCKET_DIR_ENV = "AGENT_BROWSER_SOCKET_DIR";

/** agent-browser refuses a socket path longer than this many bytes ("Socket path would be N bytes (max 103)"). */
export const MAX_SOCKET_PATH_BYTES = 103;
/** Session counter allowed for in the socket name; 3 digits also covers the 6-char b-check-/b-probe- throwaway ids. */
const SOCKET_COUNTER_HEADROOM = 999;
/** The longest socket file name we expect: a full 8-char caller part, a 3-digit counter and agent-browser's ".sock". */
export const LONGEST_SOCKET_NAME = `${sessionId("z".repeat(64), SOCKET_COUNTER_HEADROOM)}.sock`;
/** Prefix of the short runtime dir under /tmp, used when the default one would make the socket path too long. */
const SHORT_DIR_PREFIX = "cm-";
const SHORT_DIR_HASH_LEN = 8;
const PRIVATE_DIR_MODE = 0o700;

/** True when a socket for any session in `dir` fits agent-browser's limit. */
export const socketFits = (dir: string) => Buffer.byteLength(join(dir, LONGEST_SOCKET_NAME)) <= MAX_SOCKET_PATH_BYTES;

/** Short, stable dir for this app home: /tmp/cm-<sha1(browserDir) 8 hex>, or under os.tmpdir() if there is no /tmp. */
export function shortRuntimeDir(): string {
  const hash = createHash("sha1").update(browserDir()).digest("hex").slice(0, SHORT_DIR_HASH_LEN);
  return join(existsSync("/tmp") ? "/tmp" : tmpdir(), `${SHORT_DIR_PREFIX}${hash}`);
}

/** Creates `dir` as 0700 and refuses it unless it is a real directory owned by us (it sits in a shared /tmp). */
function ensurePrivateDir(dir: string): string {
  let st = lstatSync(dir, { throwIfNoEntry: false });
  if (!st) {
    mkdirSync(dir, { recursive: true, mode: PRIVATE_DIR_MODE });
    st = lstatSync(dir);
  }
  const uid = process.getuid?.();
  if (!st.isDirectory() || (uid !== undefined && st.uid !== uid)) {
    throw new Error(`browser runtime dir ${dir} is not a directory owned by uid ${uid} (owner uid ${st.uid}); remove it and retry`);
  }
  if ((st.mode & 0o777) !== PRIVATE_DIR_MODE) chmodSync(dir, PRIVATE_DIR_MODE);
  return dir;
}

/**
 * Our own agent-browser runtime dir, so the pid files are where we look whatever XDG_RUNTIME_DIR or HOME say. It holds
 * unix sockets, so when <appDir>/browser/run is too long for one (long CLAUDE_MANAGER_HOME or HOME) a short private
 * dir under /tmp is used instead; the same app home always maps to the same dir, so the reaper finds its files.
 */
export function runtimeDir(): string {
  const dir = join(browserDir(), "run");
  return socketFits(dir) ? dir : ensurePrivateDir(shortRuntimeDir());
}

/** Stealth is on only when a real Chrome was found. */
export const stealthOf = (chrome: ChromeInfo | null): Stealth => (chrome ? "on" : "off");

/**
 * OS part of Chrome's reduced user agent. Chromium's components/embedder_support/user_agent_utils.cc
 * (GetUnifiedPlatform, IS_LINUX branch) returns "X11; Linux x86_64" on every Linux CPU, arm64 included.
 */
function osToken(platform: string): string {
  return platform === "darwin" ? "Macintosh; Intel Mac OS X 10_15_7" : "X11; Linux x86_64";
}

/** The user agent a headed Chrome of this version sends (reduced form: major.0.0.0), so headless looks the same. */
export function chromeUserAgent(chrome: ChromeInfo, platform: string = process.platform): string {
  return `Mozilla/5.0 (${osToken(platform)}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome.major}.0.0.0 Safari/537.36`;
}

/**
 * Global agent-browser flags for one session: its own empty --config, real Chrome, the automation flag, the profile
 * and the session id. Headless adds the native --user-agent, --window-size and --screen-info inside --args (never
 * agent-browser's own --user-agent, which CreepJS flags); `headed` is for `browser login` only. Without a Chrome the
 * run goes on with its default build.
 *
 * A browser without a window that the owner did not start is muted, so an agent never plays sound on their computer.
 * Chrome reads this only at launch, so a session that changes hands keeps what it started with. That is right for an
 * owner's browser an agent attaches to (it stays the owner's); the cost is that an owner who takes over an agent's
 * browser hears nothing.
 *
 * The owner's `video` session is muted too: its sound reaches him through the dashboard tab (video.stream.ts), never
 * twice, and its pages may start that sound without a click.
 *
 * `blockAds` makes the listed ad and tracker hosts unresolvable (browser.adblock.ts); openSession alone asks for it.
 */
export function buildLaunchArgs(o: LaunchOpts & { startedBy?: StartedBy; video?: boolean; blockAds?: boolean }): string[] {
  const chromeArgs = [AUTOMATION_FLAG];
  if (!o.headed && o.chrome) chromeArgs.push(`--user-agent=${chromeUserAgent(o.chrome, o.platform)}`, HEADLESS_WINDOW, HEADLESS_SCREEN);
  if (!o.headed) chromeArgs.push(...LEAN_FLAGS);
  if (o.video) chromeArgs.push(AUTOPLAY_FLAG);
  if (o.video || (!o.headed && o.startedBy !== "owner")) chromeArgs.push("--mute-audio");
  if (o.blockAds) chromeArgs.push(adBlockArg());
  const argv = ["--config", agentBrowserConfigPath()];
  if (o.chrome) argv.push("--executable-path", o.chrome.path);
  argv.push("--args", chromeArgs.join("\n"), "--profile", o.profileDir, "--session", o.session);
  if (o.headed) argv.push("--headed");
  return argv;
}

/** agent-browser's launch flag for the download folder (its env twin is AGENT_BROWSER_DOWNLOAD_PATH, which launchEnv strips). */
export const DOWNLOAD_PATH_FLAG = "--download-path";

/**
 * Global flags that send a session's page downloads to `dir` under their own names instead of the owner's ~/Downloads
 * (spike WAVE4.md §2). A flag rather than the env: it is per launch, and the runner's env is the same for every call.
 * Chrome on macOS still makes a brief temp file in ~/Downloads per download (observed; Chrome removes it at once).
 */
export const downloadPathArgs = (dir: string): string[] => [DOWNLOAD_PATH_FLAG, dir];

/**
 * The live view's frame size cap: the headless window's own size, so a 1440x813 page streams 1:1 (agent-browser's
 * default 1280x720 cap downscales it; wave 0 spike c: about +30% bytes a frame). Read when the daemon starts.
 */
export const STREAM_SIZE_ENV = { AGENT_BROWSER_STREAM_MAX_WIDTH: "1440", AGENT_BROWSER_STREAM_MAX_HEIGHT: "900" } as const;

/** agent-browser's own default for how long an action or a page load may take. */
export const PAGE_TIMEOUT_MS = 25_000;

/**
 * Environment for the runner: `base` without any AGENT_BROWSER_* variable (so the owner's shell cannot change our flags), plus our runtime dir and stream size.
 * The daemon remembers the last timeout a command sent, so every call sends one.
 */
export function launchEnv(base: Record<string, string | undefined> = process.env, pageTimeoutMs: number = PAGE_TIMEOUT_MS): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) if (v !== undefined && !k.startsWith(ENV_PREFIX)) env[k] = v;
  env[SOCKET_DIR_ENV] = runtimeDir();
  env.AGENT_BROWSER_DEFAULT_TIMEOUT = String(pageTimeoutMs);
  return { ...env, ...STREAM_SIZE_ENV };
}

/** Writes our empty agent-browser config, which --config loads instead of ~/.agent-browser/config.json or ./agent-browser.json. */
export function ensureLaunchConfig(): string {
  const path = agentBrowserConfigPath();
  mkdirSync(dirname(path), { recursive: true });
  mkdirSync(runtimeDir(), { recursive: true });
  writeFileSync(path, "{}\n");
  return path;
}
