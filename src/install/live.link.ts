import { lstatSync, mkdirSync, readlinkSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { realPath } from "../storage/path.real.ts";
import { delimiter, dirname, join, resolve } from "node:path";
import { home } from "../app.paths.ts";
import { liveBinPath } from "./live.binary.ts";
import { editUserPath } from "./win.user.path.ts";

const BIN_NAME = "claude-manager";
const LINK_DIR_MODE = 0o755;
const PROBE_TIMEOUT_MS = 2_000;
/** First line of `<bin> --help` in every release: "claude-manager <semver> — ..." (`--version` prints the bare semver, so it can't identify us). */
const HELP_RE = /^claude-manager v?\d+\.\d+\.\d+ /;

export interface LinkOptions {
  platform?: NodeJS.Platform;
  dir?: string;
  pathEnv?: string;
  /** Windows only: edits the user PATH (test seam; defaults to the registry through PowerShell). */
  userPath?: (dir: string, op: "add" | "remove") => Promise<boolean>;
}

/** Where the PATH link goes: CLAUDE_MANAGER_INSTALL_DIR (same knob as install.sh), else ~/.local/bin. */
export const linkDir = (): string => process.env.CLAUDE_MANAGER_INSTALL_DIR || join(home(), ".local", "bin");
export const linkPath = (dir: string = linkDir()): string => join(dir, BIN_NAME);

const same = (a: string, b: string): boolean => {
  try {
    return realPath(a) === realPath(b);
  } catch {
    return false; // a dangling link or a missing live binary is not "ours"
  }
};

/** True when `path` is a symlink that resolves to the live binary. */
export function isOurLink(path: string = linkPath()): boolean {
  try {
    if (!lstatSync(path).isSymbolicLink()) return false;
    return resolve(dirname(path), readlinkSync(path)) === liveBinPath() || same(path, liveBinPath());
  } catch {
    return false; // nothing at the path
  }
}

/** Cheap claude-manager check: runs `<path> --help` under a 2 s timeout and matches its first line. Never throws. */
export async function looksLikeClaudeManager(path: string): Promise<boolean> {
  try {
    const proc = Bun.spawn([path, "--help"], { stdout: "pipe", stderr: "ignore", stdin: "ignore", timeout: PROBE_TIMEOUT_MS });
    // Bun kills only the process on timeout; a grandchild (sh -> sleep) can keep the pipe open, so the read is bounded too.
    const code = await proc.exited;
    const out = await Promise.race([new Response(proc.stdout).text(), Bun.sleep(PROBE_TIMEOUT_MS).then(() => "")]);
    return code === 0 && HELP_RE.test(out);
  } catch {
    return false; // not executable, not a binary, or timed out: not ours to replace
  }
}

const onPath = (dir: string, pathEnv: string): boolean => pathEnv.split(delimiter).some((p) => p && resolve(p) === resolve(dir));

/** Atomic replace: build the symlink under a tmp name, then rename it over the target. */
function placeLink(path: string): void {
  const tmp = `${path}.${process.pid}.tmp`;
  rmSync(tmp, { force: true });
  symlinkSync(liveBinPath(), tmp);
  renameSync(tmp, path);
}

/**
 * Links `<dir>/claude-manager` to the live binary so the terminal runs the same binary as the hooks. Returns the lines
 * to print. Never edits shell profiles and never overwrites something that is not claude-manager: a symlink to the live
 * binary is left alone, a regular file or symlink that identifies as claude-manager (an install.sh copy, an old link)
 * is replaced, anything else is reported with how to fix it.
 */
export async function linkLive(opts: LinkOptions = {}): Promise<string[]> {
  if ((opts.platform ?? process.platform) === "win32") {
    // No symlink (it needs Developer Mode): the live binary's folder goes on the user PATH instead (win.user.path.ts).
    const bin = dirname(liveBinPath("win32"));
    let added: boolean;
    try {
      added = await (opts.userPath ?? editUserPath)(bin, "add");
    } catch (err) {
      // PATH is a convenience: install has already done its real work, so this is a warning with the manual fix.
      return [`Warning: could not add ${bin} to your user PATH (${(err as Error).message}). Add it yourself: Settings > System > About > Advanced system settings > Environment Variables.`];
    }
    const reachable = onPath(bin, opts.pathEnv ?? process.env.PATH ?? "");
    return added ? [`Added ${bin} to your user PATH. Open a new terminal to run claude-manager.`] : reachable ? [] : [`${bin} is on your user PATH; open a new terminal to run claude-manager.`];
  }
  const dir = opts.dir ?? linkDir();
  const path = linkPath(dir);
  const lines: string[] = [];
  mkdirSync(dir, { recursive: true, mode: LINK_DIR_MODE });
  let kind: "none" | "ours" | "replaceable" | "foreign" = "none";
  try {
    const st = lstatSync(path);
    if (isOurLink(path)) kind = "ours";
    else if ((st.isFile() || st.isSymbolicLink()) && (await looksLikeClaudeManager(path))) kind = "replaceable";
    else kind = "foreign";
  } catch {
    kind = "none"; // lstat found nothing at the path
  }
  if (kind === "foreign") {
    lines.push(`Warning: ${path} exists and is not claude-manager, so it was left alone. Fix: move it away, or run "claude-manager install" again; use --no-link to skip linking.`);
  } else {
    if (kind === "none") lines.push(`Linked ${path} -> ${liveBinPath()}`);
    if (kind === "replaceable") lines.push(`Replaced the claude-manager at ${path} with a link to ${liveBinPath()}`);
    if (kind !== "ours") placeLink(path);
  }
  if (kind !== "foreign" && !onPath(dir, opts.pathEnv ?? process.env.PATH ?? "")) lines.push(`Add to your shell profile: export PATH="${dir}:$PATH"`);
  return lines;
}

/**
 * Windows: takes the live binary's folder off the user PATH. Never throws: a failure is a warning, so uninstall (and its
 * --purge-data) goes on. Returns the line to print, or null when the folder was not there.
 */
export async function unlinkLiveWindows(userPath: LinkOptions["userPath"] = editUserPath): Promise<string | null> {
  const bin = dirname(liveBinPath("win32"));
  try {
    return (await userPath!(bin, "remove")) ? `Removed ${bin} from your user PATH` : null;
  } catch (err) {
    return `Warning: could not remove ${bin} from your user PATH (${(err as Error).message}). Remove it yourself in Environment Variables.`;
  }
}

/** Removes `<dir>/claude-manager` only when it is a symlink to the live binary; true when it did. */
export function unlinkLive(path: string = linkPath()): boolean {
  if (!isOurLink(path)) return false;
  rmSync(path);
  return true;
}
