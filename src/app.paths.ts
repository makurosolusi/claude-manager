import { realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, sep } from "node:path";

export const home = () => process.env.HOME || homedir();

/** Claude Code config dir (respects CLAUDE_CONFIG_DIR). */
export const claudeDir = () => process.env.CLAUDE_CONFIG_DIR || join(home(), ".claude");

/** Claude Code plugin cache dir (respects CLAUDE_CODE_PLUGIN_CACHE_DIR, else <claudeDir>/plugins). */
export const pluginsRoot = () => process.env.CLAUDE_CODE_PLUGIN_CACHE_DIR || join(claudeDir(), "plugins");

/** claude-manager data dir (override with CLAUDE_MANAGER_HOME). */
export const appDir = () => process.env.CLAUDE_MANAGER_HOME || join(home(), ".claude-manager");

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
  const roots = [tmpdir(), realpathSync(tmpdir())];
  if (!roots.some((r) => path === r || path.startsWith(r + sep))) {
    throw new Error(`refusing to write ${path} under test: it is outside ${tmpdir()} (a test is leaking into the real home)`);
  }
}
