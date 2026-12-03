import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, delimiter, join, resolve } from "node:path";
import { home } from "../app.paths.ts";

/** Ends the one line this module adds to a shell profile; removal deletes exactly the lines that carry it. */
export const RC_MARK = "# claude-manager: lets Terminal find the claude-manager command (remove with: claude-manager setup remove-cli)";

/** The profile Terminal reads for an interactive login shell: zsh -> ~/.zshrc, bash -> ~/.bash_profile; undefined for any other shell. */
export function rcFile(shell: string | undefined = process.env.SHELL): string | undefined {
  const name = shell ? basename(shell) : "zsh"; // macOS default shell
  if (name === "zsh") return join(home(), ".zshrc");
  if (name === "bash") return join(home(), ".bash_profile");
  return undefined;
}

const readRc = (file: string): string => (existsSync(file) ? readFileSync(file, "utf8") : "");
const isCommented = (line: string) => line.trimStart().startsWith("#");

/** `dir` as a profile would write it: under the home folder it becomes $HOME/... */
const shownDir = (dir: string) => (dir.startsWith(`${home()}/`) ? `$HOME${dir.slice(home().length)}` : dir);

/** True when `dir` is on `pathEnv`, or a profile line (not a comment) already mentions it: a login shell run by the app does not read ~/.zshrc. */
export function dirReachable(dir: string, pathEnv: string, file: string | undefined): boolean {
  if (pathEnv.split(delimiter).some((p) => p && resolve(p) === resolve(dir))) return true;
  const forms = [dir, shownDir(dir), shownDir(dir).replace("$HOME", "~")];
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

/** Deletes only the lines carrying RC_MARK; true when any was removed. */
export function removeRcLine(file: string | undefined): boolean {
  if (!file || !hasRcLine(file)) return false;
  writeFileSync(file, readRc(file).split("\n").filter((l) => !l.includes(RC_MARK)).join("\n"));
  return true;
}
