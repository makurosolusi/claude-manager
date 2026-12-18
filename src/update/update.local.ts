import { existsSync } from "node:fs";
import { realPath } from "../storage/path.real.ts";
import { compareVersions } from "./version.compare.ts";

/** What reading the live binary's version found. */
export type LiveState = { kind: "missing" } | { kind: "broken"; reason: string } | { kind: "ok"; version: string };

/** Reads the live binary's version with the injected reader (a cheap `--version` run); never throws. */
export async function readLive(livePath: string, readVersion: (bin: string) => Promise<string>): Promise<LiveState> {
  if (!existsSync(livePath)) return { kind: "missing" };
  try {
    return { kind: "ok", version: await readVersion(livePath) };
  } catch (err) {
    return { kind: "broken", reason: (err as Error).message };
  }
}

/** True when `a` and `b` are the same file once symlinks are resolved. */
export function sameFile(a: string, b: string): boolean {
  try {
    return realPath(a) === realPath(b);
  } catch {
    return false;
  }
}

/**
 * Compares the running build with the live (installed) binary, before the release is consulted. Returns a message plus
 * whether to offer `install`, when this build is not the live one and is newer than it (or nothing is live); undefined
 * means "compare with the latest release as usual".
 */
export function localBuildVerdict(current: string, bin: string, runningIsLive: boolean, live: LiveState): { message: string; offerInstall: boolean } | undefined {
  if (runningIsLive) return undefined;
  const use = `Run \`${bin} install\` to use it.`;
  if (live.kind === "missing") return { message: `This build is ${current}; no installed binary was found. ${use}`, offerInstall: true };
  if (live.kind === "broken") return { message: `This build is ${current}; the installed binary is broken (${live.reason}). ${use}`, offerInstall: true };
  if (compareVersions(current, live.version) > 0) return { message: `This build is ${current}; the installed one is ${live.version}. ${use}`, offerInstall: true };
  return undefined;
}

/** The note for an installed binary that is ahead of the latest release; undefined otherwise. */
export function liveAheadMessage(live: LiveState, release: string): string | undefined {
  return live.kind === "ok" && compareVersions(live.version, release) > 0 ? `installed ${live.version} is newer than the latest release ${release}` : undefined;
}
