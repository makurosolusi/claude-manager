import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { CliError } from "../cli.error.ts";
import { replaceExecutable } from "../install/exec.replace.ts";
import { releaseUrlProblem } from "../update/update.config.ts";
import { download } from "../update/update.service.ts";
import { agentBrowserPath } from "./browser.paths.ts";
import { AGENT_BROWSER_PIN, pinnedAsset, pinnedUrl, platformKey } from "./browser.pin.ts";

const EXEC_MODE = 0o755;
const TEMP_MODE = 0o600;
const PROBE_TIMEOUT_MS = 10_000;
const VERSION_RE = /(\d+\.\d+\.\d+)/;
/** Largest download accepted; the pinned builds are 22 to 26 MB. */
export const MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024;
/** The whole download, body included, must finish within this. */
export const DOWNLOAD_TIMEOUT_MS = 180_000;
/** Temp files older than this belong to a killed install and are removed by the next one. */
const STALE_TEMP_MS = 60 * 60 * 1000;
const TEMP_ID_LEN = 12;
const TEMP_RE = new RegExp(`^\\..+\\.[0-9a-f]{${TEMP_ID_LEN}}\\.tmp$`);

/** Where to fetch from and what to expect; every field defaults to the pinned build for this machine (tests override). */
export interface InstallSource {
  url?: string;
  sha256?: string;
  version?: string;
  target?: string;
  /** Test seams: size cap and timeout; default to the named constants. */
  maxBytes?: number;
  timeoutMs?: number;
}

/** Version `<bin> --version` prints ("agent-browser 0.45.1" gives "0.45.1"); throws when it cannot run or prints none. */
export async function probeAgentBrowser(bin: string): Promise<string> {
  const proc = Bun.spawn([bin, "--version"], { stdout: "pipe", stderr: "pipe", stdin: "ignore", timeout: PROBE_TIMEOUT_MS });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  const version = code === 0 ? VERSION_RE.exec(out)?.[1] : undefined;
  if (!version) throw new Error(`"${bin} --version" exited ${code} and printed ${JSON.stringify((out || err).trim().slice(0, 200))}, not a version`);
  return version;
}

/** Path of the pinned binary when it is installed and reports the pinned version, else undefined. */
export async function installedAgentBrowser(version: string = AGENT_BROWSER_PIN.version): Promise<string | undefined> {
  const path = agentBrowserPath(version);
  if (!existsSync(path)) return undefined;
  try {
    return (await probeAgentBrowser(path)) === version ? path : undefined;
  } catch {
    return undefined; // a broken or foreign file at the path counts as not installed, so the caller reinstalls over it
  }
}

/** Passes the body through but errors the stream once it passes `max` bytes. */
function capBody(res: Response, max: number): Response {
  const declared = Number(res.headers.get("content-length"));
  if (declared > max) throw new Error(`download is ${declared} bytes, over the ${max} byte limit`);
  let seen = 0;
  const body = res.body!.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, ctl) {
      seen += chunk.byteLength;
      if (seen > max) ctl.error(new Error(`download is over the ${max} byte limit`));
      else ctl.enqueue(chunk);
    },
  }));
  return new Response(body, { headers: res.headers });
}

/** Removes `.<name>.<id>.tmp` files an install killed mid-download left in `dir` (older than an hour, so a live install is spared). */
function sweepStaleTemps(dir: string): void {
  for (const name of readdirSync(dir)) {
    if (!TEMP_RE.test(name)) continue;
    const path = join(dir, name);
    if (Date.now() - statSync(path).mtimeMs > STALE_TEMP_MS) rmSync(path, { force: true });
  }
}

async function fetchAndInstall(src: InstallSource): Promise<string> {
  const version = src.version ?? AGENT_BROWSER_PIN.version;
  const key = platformKey();
  const asset = key ? pinnedAsset(key) : undefined;
  const url = src.url ?? (asset ? pinnedUrl(asset.name) : undefined);
  const want = (src.sha256 ?? asset?.sha256)?.toLowerCase();
  if (!url || !want) throw new CliError(`no pinned agent-browser build for ${process.platform}-${process.arch}`);
  const target = src.target ?? agentBrowserPath(version);
  mkdirSync(dirname(target), { recursive: true });
  const tmp = join(dirname(target), `.${basename(target)}.${crypto.randomUUID().replaceAll("-", "").slice(0, TEMP_ID_LEN)}.tmp`);
  try {
    sweepStaleTemps(dirname(target));
    closeSync(openSync(tmp, "wx", TEMP_MODE)); // exclusive create: never write into a file another install owns
    const before = releaseUrlProblem(url);
    if (before) throw new Error(`refusing ${url}: ${before}`);
    const res = await fetch(url, { signal: AbortSignal.timeout(src.timeoutMs ?? DOWNLOAD_TIMEOUT_MS) });
    const after = res.url ? releaseUrlProblem(res.url) : undefined;
    if (after) throw new Error(`refusing ${url}: it redirected to ${res.url}, and ${after}`);
    if (!res.ok || !res.body) throw new Error(`GET ${url} failed: HTTP ${res.status}`);
    const got = await download(capBody(res, src.maxBytes ?? MAX_DOWNLOAD_BYTES), tmp);
    if (got !== want) throw new Error(`checksum mismatch for ${url}: expected ${want}, got ${got}`);
    chmodSync(tmp, EXEC_MODE);
    const reported = await probeAgentBrowser(tmp);
    if (reported !== version) throw new Error(`downloaded binary reports version ${reported}, not ${version}`);
    replaceExecutable(tmp, target);
    return target;
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new CliError(`could not install agent-browser ${version}: ${(err as Error).message}; nothing was changed`);
  }
}

const inFlight = new Map<string, Promise<string>>();

/**
 * Downloads agent-browser to a unique temp file beside its target, checks host, size, timeout and sha256, chmods,
 * checks `--version`, then renames it into place atomically. Concurrent calls for one target share one install.
 * Any failure removes the temp file and leaves the old binary.
 */
export function installAgentBrowser(src: InstallSource = {}): Promise<string> {
  const key = src.target ?? agentBrowserPath(src.version ?? AGENT_BROWSER_PIN.version);
  const running = inFlight.get(key);
  if (running) return running;
  const p = fetchAndInstall(src).finally(() => inFlight.delete(key));
  inFlight.set(key, p);
  return p;
}

/** The pinned binary's path, installing it first when missing or at another version. */
export async function ensureAgentBrowser(): Promise<string> {
  return (await installedAgentBrowser()) ?? installAgentBrowser();
}

/**
 * The runner's lookup on every CLI call: the pinned file when it is there and not empty, with no `--version` process
 * (each CLI call is a new process, so that check would run once per verb). A missing file installs; a corrupt one fails
 * on its real call, and `browser install` / doctor still run the full check.
 */
export async function pinnedAgentBrowser(): Promise<string> {
  const path = agentBrowserPath(AGENT_BROWSER_PIN.version);
  const st = statSync(path, { throwIfNoEntry: false });
  return st?.isFile() && st.size > 0 ? path : ensureAgentBrowser();
}
