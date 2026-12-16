import { existsSync } from "node:fs";
import { realPath } from "../storage/path.real.ts";
import { CliError } from "../cli.error.ts";
import { delimiter, join } from "node:path";
import { appDir } from "../app.paths.ts";
import { resolveClaudeBin } from "../claude/claude.bin.ts";
import { liveBinPath } from "../install/live.binary.ts";
import { linkDir, looksLikeClaudeManager } from "../install/live.link.ts";
import { readJson, writeJson } from "../storage/json.file.ts";

/** What the app set up, so a later launch can repair it and `update` knows the app owns this install. */
/** `app` is null when the app ran from a disk image or App Translocation: that path is not a place to come back to. */
export interface SetupState { app: string | null; cli: boolean; claudeSetup: boolean; version: string; at: string }

/** Claude Code's official macOS/Linux install command and the page that documents it (https://code.claude.com/docs/en/setup, checked 2026-12-03). */
export const CLAUDE_INSTALL_PAGE = "https://code.claude.com/docs/en/setup";
export const CLAUDE_INSTALL_COMMAND = "curl -fsSL https://claude.ai/install.sh | bash";

const FIND_TIMEOUT_MS = 10_000;
const BUNDLE_SEGMENT = ".app/Contents/MacOS/";

export const statePath = () => join(appDir(), "setup.json");
export const readState = () => readJson<SetupState>(statePath());
export const writeState = (s: SetupState) => writeJson(statePath(), s);
export const inAppBundle = (path: string) => path.includes(BUNDLE_SEGMENT);

/**
 * Where `claude` is: the shared resolver (custom path, CLAUDE_MANAGER_CLAUDE_BIN, PATH, the installers' usual folders),
 * else the login shell's answer (as a Terminal window would give, e.g. a version manager's folder). Never throws: a shell
 * that fails to start reads as "not asked". Windows has no login shell to ask (no /bin/zsh, and SHELL is unset), so the
 * resolver's answer is the whole answer there.
 */
export async function findClaude(shell: string | undefined = process.env.SHELL, platform: string = process.platform): Promise<string | undefined> {
  const r = resolveClaudeBin(true);
  if (r.found || r.source === "config") return r.found ? r.path : undefined; // a broken custom path is not replaced by another install
  if (platform === "win32") return undefined;
  try {
    const proc = Bun.spawn([shell || "/bin/zsh", "-l", "-c", "command -v claude"], { stdout: "pipe", stderr: "ignore", stdin: "ignore", timeout: FIND_TIMEOUT_MS });
    const out = await new Response(proc.stdout).text();
    await proc.exited;
    // A login shell may print its own lines first; the answer is the last absolute path.
    return out.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("/")).at(-1);
  } catch (err) {
    console.error(`setup: could not ask ${shell || "/bin/zsh"} where claude is: ${(err as Error).message}`);
    return undefined;
  }
}

const real = (p: string): string | undefined => {
  try {
    return realPath(p);
  } catch {
    return undefined; // dangling or missing
  }
};

/** Other working claude-manager programs on PATH (and in the link dir): a manual install the app must not replace silently. */
export async function otherInstalls(pathEnv: string = process.env.PATH ?? ""): Promise<string[]> {
  const ours = real(liveBinPath());
  const seen = new Set<string>();
  const found: string[] = [];
  for (const dir of [linkDir(), ...pathEnv.split(delimiter)]) {
    const path = dir && join(dir, "claude-manager");
    const target = path ? real(path) : undefined;
    if (!path || !target || seen.has(path) || target === ours || inAppBundle(target)) continue;
    seen.add(path);
    if (await looksLikeClaudeManager(path)) found.push(path);
  }
  return found;
}

/** A disk image or App Translocation path: gone after eject or relaunch, so never recorded. */
export const isTransientPath = (path: string): boolean => path.startsWith("/Volumes/") || path.includes("/AppTranslocation/");

/**
 * True only when `execPath` really is the app's program: inside an app bundle, or the live copy the app promoted. A
 * claude-manager installed another way (install.sh, a downloaded binary) is the owner's to update.
 */
export async function appManaged(execPath: string = process.execPath): Promise<boolean> {
  const self = real(execPath);
  if (!self) return false;
  if (inAppBundle(self)) return true;
  const state = await readState();
  if (!state || self !== real(liveBinPath())) return false;
  return state.app === null || existsSync(state.app);
}

/** `update` hands over to the app only when it is the app's own program; `--check` only reports, so it always goes on. */
export async function assertUpdatableHere(check: boolean, execPath: string = process.execPath): Promise<void> {
  if (check || !(await appManaged(execPath))) return;
  throw new CliError("This claude-manager came with the claude-manager app, so the app brings new versions. To update: download the latest claude-manager app, replace the old one in Applications, and open it once; it updates the command by itself.");
}
