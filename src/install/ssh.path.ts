import { chmodSync, existsSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { realPath } from "../storage/path.real.ts";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { home } from "../app.paths.ts";

/**
 * `ssh host cmd` runs the login shell non-interactively with a short PATH, so ~/.local/bin is missing. zsh reads
 * ~/.zshenv for every invocation; bash reads ~/.bashrc for non-interactive shells only when SSH_CLIENT/SSH2_CLIENT is
 * set (the SSH_SOURCE_BASHRC build option: Debian and Ubuntu have it; macOS /bin/bash does NOT, whatever its manpage
 * says, verified on a real node). So on macOS the block always goes to ~/.zshenv, active once the login shell is zsh.
 * One marked block per file.
 */
export const SSH_BLOCK_START = "# >>> claude-manager PATH >>>";
export const SSH_BLOCK_END = "# <<< claude-manager PATH <<<";
const SSH_FILES = [".zshenv", ".bashrc"] as const;
/** What sshd typically hands a command; the probe runs shells under exactly this, nothing else. */
const SSHD_PATH = "/usr/local/bin:/usr/bin:/bin";
const PROBE_TIMEOUT_MS = 5_000;
const FILE_MODE = 0o644;

export type SshShell = "zsh" | "bash";

/** The login shell's startup file for ssh commands, or undefined for any other shell (fish, nu) and on Windows. */
export function sshShell(shell: string | undefined = process.env.SHELL, platform: string = process.platform): SshShell | undefined {
  if (platform === "win32") return undefined;
  const name = shell ? basename(shell) : "zsh"; // macOS default
  return name === "zsh" || name === "bash" ? name : undefined;
}
const fileOf = (shell: SshShell): string => join(home(), shell === "zsh" ? ".zshenv" : ".bashrc");

const dq = (s: string) => s.replace(/[\\"`$]/g, "\\$&");
function blockFor(dir: string): string {
  if (dir.includes("\n")) throw new Error(`refusing to write a PATH block for a folder name with a line break: ${JSON.stringify(dir)}`);
  const shown = dir.startsWith(`${home()}/`) ? `$HOME${dq(dir.slice(home().length))}` : dq(dir);
  // Only when missing: nested shells re-read the file and must not grow PATH.
  return `${SSH_BLOCK_START}\ncase ":$PATH:" in *":${shown}:"*) ;; *) export PATH="${shown}:$PATH" ;; esac\n${SSH_BLOCK_END}\n`;
}

/** Runs the shell the way sshd does (clean env, SSH_CLIENT set): stdout, or null when it is missing, timed out or failed. */
function probe(shell: SshShell, script: string): string | null {
  const bin = Bun.which(shell);
  if (!bin || (shell === "bash" && process.platform === "darwin")) return null; // sshd's bash never reads ~/.bashrc there; a local probe would lie
  const r = Bun.spawnSync([bin, "-c", script], { env: { HOME: home(), PATH: SSHD_PATH, SSH_CLIENT: "0.0.0.0 0 0" }, stdout: "pipe", stderr: "ignore", stdin: "ignore", timeout: PROBE_TIMEOUT_MS });
  return r.success ? r.stdout.toString() : null;
}

/** True when `dir` is on the PATH an ssh command gets under `shell`. Unknown (shell missing) counts as not reachable. */
export function sshReaches(dir: string, shell: SshShell): boolean {
  const out = probe(shell, 'printf %s "$PATH"');
  return !!out && out.split(delimiter).some((p) => p && resolve(p) === resolve(dir));
}

/** What an ssh command under `shell` does with `claude-manager`: found, missing, or the probe itself timed out or failed. */
export function sshFindsCli(shell: SshShell): "found" | "missing" | "failed" {
  const out = probe(shell, "command -v claude-manager; exit 0");
  return out === null ? "failed" : out.trim() ? "found" : "missing";
}

const startsBlock = (line: string) => line.trim() === SSH_BLOCK_START;

/** Writes through a symlinked dotfile to where it lives, via a temp file and a rename. */
function replaceFile(file: string, text: string): void {
  const real = existsSync(file) ? realPath(file) : file;
  const tmp = join(dirname(real), `.${basename(real)}.${process.pid}.tmp`);
  writeFileSync(tmp, text, { mode: FILE_MODE });
  if (existsSync(real)) chmodSync(tmp, statSync(real).mode & 0o777);
  renameSync(tmp, real);
}

const lineOf = (file: string, how: string, err: unknown): string => `Warning: could not edit ${file} (${(err as Error).message}); ${how}`;

/**
 * Puts the marked block at the TOP of the login shell's ssh startup file (a `[ -z "$PS1" ] && return` guard in the
 * stock Debian/Ubuntu ~/.bashrc would skip anything below it), unless `dir` is already on the ssh PATH. A block for
 * another dir is replaced, the same block is left alone. Returns the line to print, or null when nothing changed.
 * Never throws: a read-only or protected dotfile is a warning, install has already done its real work.
 */
export function addSshPath(dir: string, opts: { shell?: string; platform?: string } = {}): string | null {
  const login = sshShell(opts.shell, opts.platform);
  if (!login) return null;
  const sh: SshShell = (opts.platform ?? process.platform) === "darwin" ? "zsh" : login;
  const file = fileOf(sh);
  try {
    const text = existsSync(file) ? readFileSync(file, "utf8") : "";
    const block = blockFor(dir);
    const lines = text.split(/(?<=\n)/);
    const from = lines.findIndex(startsBlock);
    const to = from < 0 ? -1 : lines.findIndex((l, i) => i > from && l.trim() === SSH_BLOCK_END);
    if (from >= 0 && to < 0) return null; // unterminated: the owner's edit, leave it
    if (from < 0 && sshReaches(dir, sh)) return null;
    if (from >= 0 && lines.slice(from, to + 1).join("") === block) return null;
    replaceFile(file, from < 0 ? block + text : lines.slice(0, from).join("") + block + lines.slice(to + 1).join(""));
    return `Added a PATH block to ${file} so ssh commands find claude-manager`;
  } catch (err) {
    return lineOf(file, `add this block yourself so ssh commands find claude-manager: ${blockFor(dir).trimEnd().split("\n")[1]}`, err);
  }
}

/** Removes exactly the block from each file (a file left empty is deleted). Returns the lines to print; never throws. */
export function removeSshPath(): string[] {
  const done: string[] = [];
  for (const name of SSH_FILES) {
    const file = join(home(), name);
    try {
      if (!existsSync(file)) continue;
      const lines = readFileSync(file, "utf8").split(/(?<=\n)/);
      const from = lines.findIndex(startsBlock);
      if (from < 0) continue;
      const to = lines.findIndex((l, i) => i > from && l.trim() === SSH_BLOCK_END);
      if (to < 0) continue; // an unterminated block is the owner's edit now: leave the file alone
      const kept = [...lines.slice(0, from), ...lines.slice(to + 1)].join("");
      if (kept === "") rmSync(file); // empty after removal: deleted, whether we created it or not
      else replaceFile(file, kept);
      done.push(`Removed the claude-manager PATH block from ${file}`);
    } catch (err) {
      done.push(lineOf(file, `delete the "${SSH_BLOCK_START}" block yourself`, err));
    }
  }
  return done;
}
