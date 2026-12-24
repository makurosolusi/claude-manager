import { chmodSync, closeSync, openSync, rmSync } from "node:fs";
import { writeAll } from "./write.all.ts";
import { basename, dirname, join } from "node:path";
import { CliError } from "../cli.error.ts";
import { compareVersions } from "./version.compare.ts";
import { replaceExecutable } from "../install/exec.replace.ts";
import { exeSuffix, probeVersion } from "../install/live.binary.ts";
import { rebuildFromParts } from "./parts.fetch.ts";
import { mb, type UpdateProgress } from "./update.progress.ts";
import { keepPrevious } from "./update.rollback.ts";
import { GITHUB_API, GITHUB_DOWNLOAD, RELEASE_REPO, releaseUrlProblem, SUMS_ASSET } from "./update.config.ts";

export { compareVersions };

const BIN = "claude-manager";
const EXEC_MODE = 0o755;
/** Release asset names per platform; scripts/build.ts names the Windows builds claude-manager-windows-<arch>.exe. */
const PLATFORMS: Record<string, string> = { darwin: "darwin", linux: "linux", win32: "windows" };
const ARCHES: Record<string, string> = { x64: "x64", arm64: "arm64" };

/** Where releases are fetched from; defaults come from update.config.ts. */
export interface ReleaseSource {
  repo: string;
  api: string;
  download: string;
}

const defaultSource = (): ReleaseSource => ({ repo: RELEASE_REPO, api: GITHUB_API, download: GITHUB_DOWNLOAD });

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

export { isCompiledBinary } from "./compiled.binary.ts";

/** Streams the body into `path` while hashing it, reporting progress; returns the sha256 hex. Total is null without a Content-Length. */
export async function download(res: Response, path: string, ui?: UpdateProgress): Promise<string> {
  const len = Number(res.headers.get("content-length"));
  const total = Number.isFinite(len) && len > 0 ? len : null;
  const hasher = new Bun.CryptoHasher("sha256");
  const fd = openSync(path, "w");
  let done = 0;
  try {
    if (res.body) {
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        writeAll(fd, chunk);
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
async function get(url: string, init: { headers?: Record<string, string>; signal?: AbortSignal } = {}): Promise<Response> {
  const before = releaseUrlProblem(url);
  if (before) throw new CliError(`refusing to fetch ${url}: ${before}`);
  const res = await fetch(url, { signal: init.signal, headers: { accept: "application/vnd.github+json", ...init.headers } });
  const after = res.url ? releaseUrlProblem(res.url) : undefined;
  if (after) {
    await res.body?.cancel();
    throw new CliError(`refusing ${url}: it redirected to ${res.url}, and ${after}`);
  }
  if (!res.ok) throw new CliError(`GET ${url} failed: HTTP ${res.status}`);
  return res;
}

/** The latest published release: tag (e.g. "v0.2.0"), notes (body) and asset sizes by name. */
export interface LatestRelease { tag: string; body: string; sizes: Record<string, number>; /** GitHub's `published_at` in ms; absent when the API gave none. */ publishedAt?: number }

/** Reads the latest published release from the GitHub API. */
export async function fetchLatestRelease(src: ReleaseSource = defaultSource()): Promise<LatestRelease> {
  const url = `${src.api}/repos/${src.repo}/releases/latest`;
  const body = (await (await get(url)).json()) as { tag_name?: unknown; body?: unknown; assets?: unknown; published_at?: unknown };
  if (typeof body.tag_name !== "string") throw new CliError(`GET ${url}: response has no tag_name`);
  const sizes: Record<string, number> = {};
  for (const a of Array.isArray(body.assets) ? body.assets : []) if (typeof a?.name === "string" && typeof a?.size === "number") sizes[a.name] = a.size;
  const published = typeof body.published_at === "string" ? Date.parse(body.published_at) : NaN;
  return { tag: body.tag_name, body: typeof body.body === "string" ? body.body : "", sizes, ...(Number.isFinite(published) ? { publishedAt: published } : {}) };
}

/** Tag name (e.g. "v0.2.0") of the latest published release. */
export async function fetchLatestTag(src: ReleaseSource = defaultSource()): Promise<string> {
  return (await fetchLatestRelease(src)).tag;
}

/** Download URL of `asset` in release `tag`. */
export const assetUrl = (tag: string, asset: string, src: ReleaseSource = defaultSource()) => `${src.download}/${src.repo}/releases/download/${tag}/${asset}`;

function listedSha(sums: string, asset: string): string | undefined {
  for (const line of sums.split("\n")) {
    const m = /^([0-9a-f]{64})\s+\*?(\S+)$/i.exec(line.trim());
    if (m && m[2] === asset) return m[1]!.toLowerCase();
  }
  return undefined;
}

/** The sha256 SHA256SUMS of release `tag` lists for `asset`, and that file's text; throws when it lists none. */
async function fetchSums(tag: string, asset: string, src: ReleaseSource): Promise<{ sums: string; want: string }> {
  const sumsUrl = assetUrl(tag, SUMS_ASSET, src);
  const sums = await (await get(sumsUrl)).text();
  const want = listedSha(sums, asset);
  if (!want) throw new CliError(`${asset} is not listed in ${sumsUrl}`);
  return { sums, want };
}

/** A fresh SHA256SUMS entry of `asset`: what a file kept from an earlier download must still match. */
export const expectedSha = async (tag: string, asset: string, src: ReleaseSource = defaultSource()) => (await fetchSums(tag, asset, src)).want;

/**
 * Downloads `asset` of release `tag` into `path` and verifies its sha256 against SHA256SUMS; throws (leaving `path`
 * behind) otherwise. With `base` (the installed binary) and a release that lists `<asset>.parts`, only the changed
 * pieces are fetched; whatever goes wrong there, the full file is downloaded instead.
 */
export async function downloadVerified(tag: string, asset: string, path: string, src: ReleaseSource = defaultSource(), ui?: UpdateProgress, base?: string): Promise<void> {
  const { sums, want } = await fetchSums(tag, asset, src);
  const parts = `${asset}.parts`;
  if (base && listedSha(sums, parts)) {
    try {
      const got = await rebuildFromParts(assetUrl(tag, parts, src), base, path, get, ui);
      ui?.step("Verifying checksum…");
      if (got === want) return;
      throw new Error("the rebuilt file does not match SHA256SUMS");
    } catch (err) {
      rmSync(path, { force: true });
      console.error(`update: downloading only the changes of ${asset} (${tag}) did not work (${(err as Error).message}); downloading the whole file`);
    }
  }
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
export async function installRelease(tag: string, target: string, asset: string, src: ReleaseSource = defaultSource(), ui?: UpdateProgress, opts: { keepPrevious?: boolean } = {}): Promise<void> {
  // Same directory as the target so rename() stays on one filesystem and is atomic.
  const tmp = join(dirname(target), `.${basename(target)}.update-${process.pid}${exeSuffix()}`);
  const prepared = await import("./update.prepared.ts");
  try {
    await prepared.obtainRelease(tag, asset, tmp, src, ui, target);
    ui?.step("Installing…");
    chmodSync(tmp, EXEC_MODE);
    await (await import("../install/sign.local.ts")).signLocal(tmp); // after the checksum: macOS gets a stable signature so privacy grants survive (never fails the update)
    // Run it before it replaces anything: a release that can't start (wrong arch, broken build) must leave the old binary.
    const version = await probeVersion(tmp);
    if (compareVersions(version, tag) !== 0) throw new Error(`${asset} reports version ${version}, not ${tag}`);
    if (opts.keepPrevious) keepPrevious(target); // `<target>.prev`, for a rollback if the new version does not come up
    replaceExecutable(tmp, target);
    prepared.dropPrepared();
  } catch (err) {
    rmSync(tmp, { force: true });
    if (err instanceof CliError) throw err;
    throw new CliError(`could not replace ${target}: ${(err as Error).message}; the old binary was kept`);
  }
}
