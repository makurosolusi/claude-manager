import { basename, isAbsolute, relative } from "node:path";
import { isControlPath, isSecretPath, underAppDir } from "./policy.eval.paths.ts";
import type { ExtraPath, PolicyFs } from "./policy.types.ts";

// A row's `extraPaths` (policy.extrapaths.ts) for `decide`'s in-scope check. Hook fast path: node built-ins only.

/** A dated backup next to a file (`<file>.bak-YYYY-MM-DD[-n]`) is matched as the file itself. */
const BACKUP_RE = /\.bak-\d{4}-\d{2}-\d{2}(?:-\d+)?$/;
/** Claude Code's credentials and state files: never reachable through extraPaths, whatever the glob. */
const EXCLUDED_BASES = [".credentials.json", ".claude.json"];
const APP_DIR_NAME = ".claude-manager";

/** Secrets, Claude Code settings/MCP config (Settings API), the state files and claude-manager's own dir. */
function excluded(p: string, fs: PolicyFs): boolean {
  return isSecretPath(p) || isControlPath(p) || EXCLUDED_BASES.includes(basename(p).toLowerCase()) || underAppDir([], [p], fs);
}

/**
 * True when the canonical `target` (symlinks and `..` already resolved) matches one of the row's globs, tested as the
 * absolute path and, under `home` (canonical), as `~/<rel>`. The hard exclusions win over any glob.
 */
export function inExtraPaths(target: string | null, entries: ExtraPath[] | undefined, home: string | null, fs: PolicyFs): boolean {
  if (!target || !entries?.length) return false;
  const plain = target.replace(BACKUP_RE, "");
  if (excluded(target, fs) || excluded(plain, fs)) return false;
  const forms = [plain];
  const rel = home ? relative(home, plain) : "";
  if (rel && !rel.startsWith("..") && !isAbsolute(rel)) {
    // `~/.claude-manager` stays control even when CLAUDE_MANAGER_HOME points the app dir elsewhere.
    if (rel === APP_DIR_NAME || rel.startsWith(`${APP_DIR_NAME}/`)) return false;
    forms.push(`~/${rel}`);
  }
  return entries.some((e) => {
    const re = new RegExp(e.re);
    return forms.some((f) => re.test(f));
  });
}
