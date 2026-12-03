import { existsSync, realpathSync } from "node:fs";
import { delimiter, join } from "node:path";
import { appDir } from "../app.paths.ts";
import { liveBinPath } from "../install/live.binary.ts";
import { linkDir, looksLikeClaudeManager } from "../install/live.link.ts";
import { readJson, writeJson } from "../storage/json.file.ts";

/** What the app set up, so a later launch can repair it and `update` knows the app owns this install. */
export interface SetupState { app: string; cli: boolean; claudeSetup: boolean; version: string; at: string }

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
 * Where `claude` is, asked of the login shell as a Terminal window would (the app has no PATH of its own).
 * Never throws: a shell that fails to start reads as "not found".
 */
export async function findClaude(shell: string | undefined = process.env.SHELL): Promise<string | undefined> {
  try {
    const proc = Bun.spawn([shell || "/bin/zsh", "-l", "-c", "command -v claude"], { stdout: "pipe", stderr: "ignore", stdin: "ignore", timeout: FIND_TIMEOUT_MS });
    const out = await new Response(proc.stdout).text();
    await proc.exited;
    // A login shell may print its own lines first; the answer is the last absolute path.
    return out.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("/")).at(-1);
  } catch {
    return undefined; // no shell to ask: the UI then offers the installer
  }
}

const real = (p: string): string | undefined => {
  try {
    return realpathSync(p);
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

/** The install is the app's when this binary runs from the bundle, or the app set it up and still exists. */
export async function appManaged(execPath: string = process.execPath): Promise<boolean> {
  if (inAppBundle(execPath)) return true;
  const state = await readState();
  return !!state && existsSync(state.app) && existsSync(liveBinPath());
}
