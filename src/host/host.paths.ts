import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { appDir } from "../app.paths.ts";

/** Host files live here (PLAN/10 §4.2), dir 0700. */
export const hostDir = () => join(appDir(), "host");
export const hostSockPath = () => join(hostDir(), "host.sock");
export const hostPidPath = () => join(hostDir(), "host.pid");
export const hostStatePath = () => join(hostDir(), "state.json");
export const hostLogPath = () => join(hostDir(), "host.log");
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
