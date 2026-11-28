import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { claudeDir } from "../app.paths.ts";
import { managedSettingsPaths } from "../policy/policy.managed.ts";
import type { ClaudeScope } from "../server/claude.types.ts";

// Where Claude Code's settings files live (PLAN/17 §2, §5). Paths only; nothing here reads a file's content.

/** Upward walk cap for the git root and ancestor scans. */
export const MAX_ANCESTOR_LEVELS = 32;
const SETTINGS_FILE = "settings.json";
const LOCAL_FILE = "settings.local.json";

const home = () => process.env.HOME || homedir();

/** Nearest dir holding `.git`, walking up from `cwd` at most MAX_ANCESTOR_LEVELS and never to HOME or above it; else `cwd`. */
export function gitRoot(cwd: string): string {
  const stop = home();
  let dir = cwd;
  for (let i = 0; i < MAX_ANCESTOR_LEVELS && dir !== stop; i++) {
    if (existsSync(join(dir, ".git"))) return dir;
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return cwd;
}

/** `~/.claude/settings.json` (honours CLAUDE_CONFIG_DIR). */
export const userSettingsPath = () => join(claudeDir(), SETTINGS_FILE);
/** `<root>/.claude/settings.json`, the shared (committed) project file. */
export const projectSettingsPath = (root: string) => join(root, ".claude", SETTINGS_FILE);
/** `<root>/.claude/settings.local.json`, the one the page writes to by default when a project is chosen. */
export const localSettingsPath = (root: string) => join(root, ".claude", LOCAL_FILE);

/** One settings file Claude Code reads, in precedence order within its scope. */
export interface SettingsFile { scope: ClaudeScope; path: string; legacy?: boolean }

/**
 * Every settings file for `cwd` (null = no project: user and managed only), lowest precedence first: user, project,
 * local (the legacy cwd copy when it differs from the git root one, then the git root one), then the managed files.
 * ponytail: the legacy copy is ranked below the root one; the docs only say it "is still read".
 */
export function settingsFiles(cwd: string | null, managed: () => string[] = managedSettingsPaths): SettingsFile[] {
  const out: SettingsFile[] = [{ scope: "user", path: userSettingsPath() }];
  if (cwd !== null) {
    const root = gitRoot(cwd);
    out.push({ scope: "project", path: projectSettingsPath(root) });
    if (root !== cwd) out.push({ scope: "local", path: localSettingsPath(cwd), legacy: true });
    out.push({ scope: "local", path: localSettingsPath(root) });
  }
  for (const path of managed()) out.push({ scope: "managed", path });
  return out;
}

/** The file a write to `scope` goes to; project and local need a project root (null = none chosen: undefined). */
export function writablePath(scope: Exclude<ClaudeScope, "managed">, root: string | null): string | undefined {
  if (scope === "user") return userSettingsPath();
  if (root === null) return undefined;
  return scope === "project" ? projectSettingsPath(root) : localSettingsPath(root);
}
