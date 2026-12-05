import { chmodSync, closeSync, openSync, rmSync, writeSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { CliError } from "../cli.error.ts";
import { replaceExecutable } from "../install/exec.replace.ts";
import { exeSuffix, probeVersion } from "../install/live.binary.ts";
import { mb, type UpdateProgress } from "./update.progress.ts";
import { GITHUB_API, GITHUB_DOWNLOAD, RELEASE_REPO, releaseUrlProblem, SUMS_ASSET } from "./update.config.ts";

const BIN = "claude-manager";
const EXEC_MODE = 0o755;
/** Release asset names per platform; scripts/build.ts names the Windows builds claude-manager-windows-<arch>.exe. */
const PLATFORMS: Record<string, string> = { darwin: "darwin", linux: "linux", win32: "windows" };
const ARCHES: Record<string, string> = { x64: "x64", arm64: "arm64" };
const BUN_RUNTIMES = new Set(["bun", "bun.exe"]);

/** Where releases are fetched from; defaults come from update.config.ts. */
export interface ReleaseSource {
  repo: string;
  api: string;
  download: string;
}

const defaultSource = (): ReleaseSource => ({ repo: RELEASE_REPO, api: GITHUB_API, download: GITHUB_DOWNLOAD });

function parseVersion(v: string): [number, number, number] {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v.trim());
  if (!m) throw new CliError(`invalid version "${v}": expected major.minor.patch`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** Numeric semver compare (major.minor.patch, optional "v"): -1, 0 or 1. */
export function compareVersions(a: string, b: string): number {
  const [x, y] = [parseVersion(a), parseVersion(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! < y[i]! ? -1 : 1;
  return 0;
}

/** "x.y.z" of a release tag such as "v3.10.0"; undefined for a prerelease or any other tag, which is never offered as an update. */
export function releaseVersion(tag: string): string | undefined {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(tag.trim());
  return m ? `${Number(m[1])}.${Number(m[2])}.${Number(m[3])}` : undefined;
}

/** Release asset name for a platform/arch, e.g. claude-manager-darwin-arm64 or claude-manager-windows-x64.exe. */
export function assetName(platform: string = process.platform, arch: string = process.arch): string {
  const os = PLATFORMS[platform];
  const cpu = ARCHES[arch];
  if (!os || !cpu) throw new CliError(`no release binary for ${platform}-${arch}; supported: darwin/linux/win32 on x64/arm64`);
  return `${BIN}-${os}-${cpu}${exeSuffix(platform)}`;
}

/** True when running as a compiled binary rather than `bun src/cli.ts`. */
export function isCompiledBinary(execPath: string = process.execPath): boolean {
  return !BUN_RUNTIMES.has(basename(execPath).toLowerCase());
}

/** Streams the body into `path` while hashing it, reporting progress; returns the sha256 hex. Total is null without a Content-Length. */
async function download(res: Response, path: string, ui?: UpdateProgress): Promise<string> {
  const len = Number(res.headers.get("content-length"));
  const total = Number.isFinite(len) && len > 0 ? len : null;
  const hasher = new Bun.CryptoHasher("sha256");
  const fd = openSync(path, "w");
  let done = 0;
  try {
    if (res.body) {
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        writeSync(fd, chunk);
        hasher.update(chunk);
        done += chunk.byteLength;
        ui?.download(done, total);
      }
    }
    ui?.download(done, total);
  } finally {
    closeSync(fd);
    ui?.endDownload();
  }
  return hasher.digest("hex");
}

/** GET from a release host only; a redirect that ends anywhere else is refused before the body is read. */
async function get(url: string): Promise<Response> {
  const before = releaseUrlProblem(url);
  if (before) throw new CliError(`refusing to fetch ${url}: ${before}`);
  const res = await fetch(url, { headers: { accept: "application/vnd.github+json" } });
  const after = res.url ? releaseUrlProblem(res.url) : undefined;
  if (after) {
    await res.body?.cancel();
    throw new CliError(`refusing ${url}: it redirected to ${res.url}, and ${after}`);
  }
  if (!res.ok) throw new CliError(`GET ${url} failed: HTTP ${res.status}`);
  return res;
}

/** The latest published release: tag (e.g. "v0.2.0"), notes (body) and asset sizes by name. */
export interface LatestRelease { tag: string; body: string; sizes: Record<string, number> }

/** Reads the latest published release from the GitHub API. */
export async function fetchLatestRelease(src: ReleaseSource = defaultSource()): Promise<LatestRelease> {
  const url = `${src.api}/repos/${src.repo}/releases/latest`;
  const body = (await (await get(url)).json()) as { tag_name?: unknown; body?: unknown; assets?: unknown };
  if (typeof body.tag_name !== "string") throw new CliError(`GET ${url}: response has no tag_name`);
  const sizes: Record<string, number> = {};
  for (const a of Array.isArray(body.assets) ? body.assets : []) if (typeof a?.name === "string" && typeof a?.size === "number") sizes[a.name] = a.size;
  return { tag: body.tag_name, body: typeof body.body === "string" ? body.body : "", sizes };
}

/** Tag name (e.g. "v0.2.0") of the latest published release. */
export async function fetchLatestTag(src: ReleaseSource = defaultSource()): Promise<string> {
  return (await fetchLatestRelease(src)).tag;
}

/** Download URL of `asset` in release `tag`. */
export const assetUrl = (tag: string, asset: string, src: ReleaseSource = defaultSource()) => `${src.download}/${src.repo}/releases/download/${tag}/${asset}`;

function expectedSha(sums: string, asset: string, url: string): string {
  for (const line of sums.split("\n")) {
    const m = /^([0-9a-f]{64})\s+\*?(\S+)$/i.exec(line.trim());
    if (m && m[2] === asset) return m[1]!.toLowerCase();
  }
  throw new CliError(`${asset} is not listed in ${url}`);
}

/** Downloads `asset` of release `tag` into `path` and verifies its sha256 against SHA256SUMS; throws (leaving `path` behind) otherwise. */
export async function downloadVerified(tag: string, asset: string, path: string, src: ReleaseSource = defaultSource(), ui?: UpdateProgress): Promise<void> {
  const sumsUrl = assetUrl(tag, SUMS_ASSET, src);
  const want = expectedSha(await (await get(sumsUrl)).text(), asset, sumsUrl);
  const res = await get(assetUrl(tag, asset, src));
  const size = Number(res.headers.get("content-length"));
  ui?.step(`Downloading ${asset}${size > 0 ? ` (${mb(size)} MB)` : ""}`);
  let got: string;
  try {
    got = await download(res, path, ui);
  } catch (err) {
    throw new CliError(`download of ${asset} (${tag}) failed: ${(err as Error).message}; nothing was changed`);
  }
  ui?.step("Verifying checksum…");
  if (got !== want) throw new CliError(`checksum mismatch for ${asset} (${tag}): expected ${want}, got ${got}; nothing was changed`);
}

/** Downloads `asset` of release `tag`, verifies its sha256, checks `--version` prints `tag`, then atomically replaces `target`. */
export async function installRelease(tag: string, target: string, asset: string, src: ReleaseSource = defaultSource(), ui?: UpdateProgress): Promise<void> {
  // Same directory as the target so rename() stays on one filesystem and is atomic.
  const tmp = join(dirname(target), `.${basename(target)}.update-${process.pid}${exeSuffix()}`);
  try {
    await downloadVerified(tag, asset, tmp, src, ui);
    ui?.step("Installing…");
    chmodSync(tmp, EXEC_MODE);
    // Run it before it replaces anything: a release that can't start (wrong arch, broken build) must leave the old binary.
    const version = await probeVersion(tmp);
    if (compareVersions(version, tag) !== 0) throw new Error(`${asset} reports version ${version}, not ${tag}`);
    replaceExecutable(tmp, target);
  } catch (err) {
    rmSync(tmp, { force: true });
    if (err instanceof CliError) throw err;
    throw new CliError(`could not replace ${target}: ${(err as Error).message}; the old binary was kept`);
  }
}
