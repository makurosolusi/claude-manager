import { chmodSync, copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import pkg from "../../package.json" with { type: "json" };
import { appDir, claudeDir, home } from "../app.paths.ts";
import { replaceExecutable } from "./exec.replace.ts";
import { wrapHook } from "./hook.command.form.ts";
import { type DoctorCheck, fixRun } from "../commands/doctor.types.ts";
import type { InstallPaths } from "../policy/policy.hook.env.ts";
import { readJson, writeJson } from "../storage/json.file.ts";
import { sameFile } from "../update/update.local.ts";
import { isCompiledBinary } from "../update/compiled.binary.ts";

/**
 * The live binary: a private copy under the app dir that every hook, the host and the MCP server run.
 * Only `install` and `update` promote a binary to it, so rebuilding a checkout's `dist/claude-manager` (or any other
 * build) never changes the owner's hooks. QA builds go elsewhere: `bun run build -- --out dist/qa/claude-manager`.
 */
export const liveBinPath = (platform: string = process.platform) => join(appDir(), "bin", `claude-manager${exeSuffix(platform)}`);
/** ".exe" on Windows, where only that extension makes a file a program on PATH (PATHEXT). */
export const exeSuffix = (platform: string = process.platform) => (platform === "win32" ? ".exe" : "");
const liveInfoPath = () => join(appDir(), "bin", "live.json");

/** The paths are what hooks trust instead of their environment (policy.hook.env.ts). */
export interface LiveInfo extends InstallPaths { version: string; sha256: string; from: string; at: string }

const BIN_DIR_MODE = 0o700;
const EXEC_MODE = 0o755;
const VERSION_TIMEOUT_MS = 10_000;
const SEMVER_RE = /^v?(\d+\.\d+\.\d+)\s*$/;

/** The command hooks should run: the live copy when this is a compiled binary and one exists; else `execPath` unchanged. */
export function liveExecPath(execPath: string): string {
  return isCompiledBinary(execPath) && existsSync(liveBinPath()) ? liveBinPath() : execPath;
}

/** What `bin/live.json` records about the live binary; undefined before the first promotion. */
export const liveInfo = (): Promise<LiveInfo | undefined> => readJson<LiveInfo>(liveInfoPath());

/** Runs `<bin> --version`; returns the semver it prints, or throws with what it printed instead. */
export async function probeVersion(bin: string, timeoutMs = VERSION_TIMEOUT_MS): Promise<string> {
  const proc = Bun.spawn([bin, "--version"], { stdout: "pipe", stderr: "pipe", stdin: "ignore", timeout: timeoutMs });
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  const version = code === 0 ? SEMVER_RE.exec(out.trim())?.[1] : undefined;
  if (!version) throw new Error(`"${bin} --version" exited ${code} and printed ${JSON.stringify((out || err).trim().slice(0, 200))}, not a version`);
  return version;
}

/**
 * Makes `src` the live binary: copy to a tmp file next to it, check that `--version` prints a semver, then rename over
 * the live path. rename() is atomic, so a hook already running keeps the old inode and the next one gets the new file.
 */
export async function promoteBinary(src: string): Promise<LiveInfo> {
  const live = liveBinPath();
  wrapHook(live, []); // refuses a path the hooks couldn't run from, before anything is written
  const tmp = `${live}.${process.pid}.tmp${exeSuffix()}`;
  const dir = join(live, "..");
  mkdirSync(dir, { recursive: true, mode: BIN_DIR_MODE });
  chmodSync(dir, BIN_DIR_MODE); // mkdir's mode is ignored for an existing dir (older installs, umask)
  try {
    // `update` installs straight into the live path and then runs `<live> update --finish`, so src can be the live file
    // itself, running right now. Copying it onto itself and renaming it aside is pointless and fails on Windows (EBUSY).
    const inPlace = sameFile(src, live);
    const bin = inPlace ? live : tmp;
    if (!inPlace) {
      copyFileSync(src, tmp);
      chmodSync(tmp, EXEC_MODE);
      await (await import("./sign.local.ts")).signLocal(tmp); // lazy: hooks import this file. macOS: a stable signature, so privacy grants survive updates (never fails the promotion)
    }
    const version = await probeVersion(bin);
    const sha256 = new Bun.CryptoHasher("sha256").update(await Bun.file(bin).arrayBuffer()).digest("hex");
    const configDirs = [...new Set([...((await liveInfo())?.configDirs ?? []), resolve(claudeDir())])];
    // Before the swap and before live.json changes: the last moment the old program and its version are both known.
    await (await import("./previous.binary.ts")).keepPreviousVersion(src, version); // lazy: hooks import this file. Never throws
    if (!inPlace) replaceExecutable(tmp, live);
    const info: LiveInfo = { version, sha256, from: src, at: new Date().toISOString(), app: resolve(appDir()), home: resolve(home()), configDirs };
    await writeJson(liveInfoPath(), info);
    return info;
  } catch (err) {
    rmSync(tmp, { force: true });
    throw new Error(`promote ${src} to the live binary ${live}: ${(err as Error).message}`, { cause: err });
  }
}

/** Doctor: a policy hook must run the live binary, or a rebuild of whatever it points at changes the owner's hook. */
export function liveHookCheck(hookBin: string): DoctorCheck {
  if (hookBin === liveBinPath()) return { ok: true, label: "policy hook installed and runnable (live binary)" };
  return { ok: "warn", label: `policy hook runs ${hookBin}, not the live binary ${liveBinPath()}: rebuilding it changes the hook. ${fixRun("claude-manager install")}` };
}

/** Doctor info line when the live binary is a different version from the one running. */
export async function liveVersionCheck(running: string = pkg.version): Promise<DoctorCheck[]> {
  const info = await liveInfo();
  if (!info || info.version === running) return [];
  return [{ ok: true, label: `live binary is ${info.version}, this one is ${running} (promoted ${info.at} from ${info.from})` }];
}
