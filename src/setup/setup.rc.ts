import { appendFileSync, chmodSync, existsSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { realPath } from "../storage/path.real.ts";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { home } from "../app.paths.ts";

/** Ends the one line this module adds to a shell profile; removal deletes exactly the lines that carry it. */
export const RC_MARK = "# claude-manager: lets Terminal find the claude-manager command (remove with: claude-manager setup remove-cli)";

/**
 * The profile Terminal reads for an interactive login shell: zsh -> ~/.zshrc; bash -> ~/.bash_profile when it exists,
 * else ~/.profile (bash reads only the first of them); undefined for any other shell, and on Windows, where the
 * live binary's folder goes on the user PATH instead (live.link.ts, win.user.path.ts).
 */
export function rcFile(shell: string | undefined = process.env.SHELL, platform: string = process.platform): string | undefined {
  if (platform === "win32") return undefined;
  const name = shell ? basename(shell) : "zsh"; // macOS default shell
  if (name === "zsh") return join(home(), ".zshrc");
  if (name === "bash") return existsSync(join(home(), ".bash_profile")) ? join(home(), ".bash_profile") : join(home(), ".profile");
  return undefined;
}

/** Every profile this module may have written to, whichever shell is the login shell now. */
export const allRcFiles = (): string[] => [".zshrc", ".bash_profile", ".profile"].map((f) => join(home(), f));

const readRc = (file: string): string => (existsSync(file) ? readFileSync(file, "utf8") : "");
const isCommented = (line: string) => line.trimStart().startsWith("#");
const dq = (s: string) => s.replace(/[\\"`$]/g, "\\$&"); // inside double quotes

/** `dir` as a profile would write it, safe inside double quotes: under the home folder it becomes $HOME/... */
function shownDir(dir: string): string {
  if (dir.includes("\n")) throw new Error(`refusing to write a PATH line for a folder name with a line break: ${JSON.stringify(dir)}`);
  return dir.startsWith(`${home()}/`) ? `$HOME${dq(dir.slice(home().length))}` : dq(dir);
}

/** True when `dir` is on `pathEnv`, or a profile line (not a comment) already mentions it: a login shell run by the app does not read ~/.zshrc. */
export function dirReachable(dir: string, pathEnv: string, file: string | undefined): boolean {
  if (pathEnv.split(delimiter).some((p) => p && resolve(p) === resolve(dir))) return true;
  const shown = shownDir(dir);
  const forms = [dir, shown, shown.replace("$HOME", "~")];
  return !!file && readRc(file).split("\n").some((l) => !isCommented(l) && !l.includes(RC_MARK) && forms.some((f) => l.includes(f)));
}

export const hasRcLine = (file: string | undefined): boolean => !!file && readRc(file).includes(RC_MARK);

/** Appends the marked PATH line for `dir` once. Returns true when it wrote one. */
export function addRcLine(file: string, dir: string): boolean {
  if (hasRcLine(file)) return false;
  const text = readRc(file);
  appendFileSync(file, `${text && !text.endsWith("\n") ? "\n" : ""}export PATH="${shownDir(dir)}:$PATH" ${RC_MARK}\n`);
  return true;
}

/**
 * Deletes only the lines carrying RC_MARK (with their line break); true when any was removed. A symlinked profile
 * (dotfiles repo) is edited where it really lives, through a temp file and a rename so a crash cannot truncate it.
 */
export function removeRcLine(file: string | undefined): boolean {
  if (!file || !hasRcLine(file)) return false;
  const real = realPath(file);
  const kept = readFileSync(real, "utf8").split(/(?<=\n)/).filter((l) => !l.includes(RC_MARK));
  const tmp = join(dirname(real), `.${basename(real)}.${process.pid}.tmp`);
  writeFileSync(tmp, kept.join(""));
  chmodSync(tmp, statSync(real).mode & 0o777);
  renameSync(tmp, real);
  return true;
}

/** Removes the marked line from every profile that has it; the files it was removed from. */
export const removeAllRcLines = (): string[] => allRcFiles().filter((f) => removeRcLine(f));
