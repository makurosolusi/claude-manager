import { homedir, tmpdir } from "node:os";
import { realPath } from "./storage/path.real.ts";
import { join, sep } from "node:path";

export const home = () => process.env.HOME || homedir();

/** Env var the test preload sets to the owner's real HOME; child processes inherit it with the rest of the env. */
export const TEST_REAL_HOME_ENV = "CLAUDE_MANAGER_TEST_REAL_HOME";

/**
 * Under `bun test` throws when `dir` is the owner's real `~/.claude` or `~/.claude-manager` (recorded by the preload before
 * it swaps HOME; os.userInfo() can't be used, as Bun's follows HOME): a test must never read or write the live state.
 */
export function assertNotRealHome(dir: string): string {
  const real = process.env[TEST_REAL_HOME_ENV];
  if (process.env.NODE_ENV !== "test" || !real) return dir;
  for (const name of [".claude", ".claude-manager"]) {
    const root = join(real, name);
    if (dir === root || dir.startsWith(root + sep)) throw new Error(`refusing ${dir} under test: it is the real ${root} (set HOME / CLAUDE_MANAGER_HOME to a temp dir)`);
  }
  return dir;
}

/** Claude Code config dir (respects CLAUDE_CONFIG_DIR). */
export const claudeDir = () => assertNotRealHome(process.env.CLAUDE_CONFIG_DIR || join(home(), ".claude"));

/** Claude Code plugin cache dir (respects CLAUDE_CODE_PLUGIN_CACHE_DIR, else <claudeDir>/plugins). */
export const pluginsRoot = () => process.env.CLAUDE_CODE_PLUGIN_CACHE_DIR || join(claudeDir(), "plugins");

/** claude-manager data dir (override with CLAUDE_MANAGER_HOME). */
export const appDir = () => assertNotRealHome(process.env.CLAUDE_MANAGER_HOME || join(home(), ".claude-manager"));

/** Claude Code state file holding the pricing cache (~/.claude.json, or inside CLAUDE_CONFIG_DIR). */
export const claudeStateFile = () =>
  process.env.CLAUDE_CONFIG_DIR ? join(process.env.CLAUDE_CONFIG_DIR, ".claude.json") : join(home(), ".claude.json");

export const dbPath = () => join(appDir(), "data.db");

/**
 * Under `bun test` (NODE_ENV=test) throws for a write target outside os.tmpdir(), so a test can never touch the real home.
 * Both the symlinked and the resolved tmpdir count (macOS: /var is /private/var).
 */
export function assertTestWriteSafe(path: string): void {
  if (process.env.NODE_ENV !== "test") return;
  const roots = [tmpdir(), realPath(tmpdir())];
  if (!roots.some((r) => path === r || path.startsWith(r + sep))) {
    throw new Error(`refusing to write ${path} under test: it is outside ${tmpdir()} (a test is leaking into the real home)`);
  }
}
