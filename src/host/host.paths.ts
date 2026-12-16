import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";

/** Host files live here (PLAN/10 §4.2), dir 0700. */
export const hostDir = () => join(appDir(), "host");
/**
 * The host socket: `host.sock` in the host dir; on Windows the named pipe `\\.\pipe\claude-manager-<hash>`, unique to
 * this host dir (so to the user and the state dir; Windows paths are case-insensitive). host.pipe.ts says why.
 */
export function hostSockPath(platform: string = process.platform, dir: string = hostDir()): string {
  if (platform !== "win32") return join(dir, "host.sock");
  return `\\\\.\\pipe\\${HOST_PIPE_PREFIX}${createHash("sha256").update(dir.toLowerCase()).digest("hex").slice(0, 12)}`;
}
/** Start of the host pipe's name; the policy (policy.three.ts) refuses commands that name it. */
export const HOST_PIPE_PREFIX = "claude-manager-";
/** Removes a leftover socket file; a Windows pipe vanishes with its host, so there is nothing to remove. */
export function removeHostSock(path: string = hostSockPath()): void {
  if (process.platform !== "win32") rmSync(path, { force: true });
}
export const hostPidPath = () => join(hostDir(), "host.pid");
export const hostStatePath = () => join(hostDir(), "state.json");
export const hostLogPath = () => join(hostDir(), "host.log");
/** The host overwrites this before every path resolution (storage/path.real.ts): after a freeze it names the path it stuck on. */
export const hostRealpathPath = () => join(hostDir(), "last-realpath.txt");
/** ISO times of recent host spawns, for the restart cap. */
export const hostStartsPath = () => join(hostDir(), "starts.json");
/** Held while checking for a live host and binding the socket. */
export const hostServeLockPath = () => join(hostDir(), "serve.lock");
/** Held by `ensureHost` while it checks, spawns and waits. */
export const hostEnsureLockPath = () => join(hostDir(), "ensure.lock");

/** Written by `host stop`: the owner stopped the host on purpose, so background ticks must not restart it. */
export const hostStoppedPath = () => join(hostDir(), "stopped-by-owner");

/** Creates the host dir and forces it to 0700 (mkdir's mode is ignored for an existing dir). */
export function ensureHostDir(): string {
  const dir = hostDir();
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
  } catch (err) {
    throw new Error(`create host dir ${dir}: ${(err as Error).message}`, { cause: err });
  }
  return dir;
}
