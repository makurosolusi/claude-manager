import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isSecretPath } from "../policy/policy.eval.paths.ts";
import { isProtectionFile } from "../policy/policy.three.ts";

// Which helper cards may wait long for the owner (#431), and when a late yes no longer counts. This loosens a strict
// rule, so every doubt answers "no": the card then keeps the normal timeout.

/** What a long-waiting card remembers from the moment it was made: the manager folder, its branch and the target file. */
export interface CardWait { cwd: string; branch: string; file: string }

const EDIT_TOOLS = new Set(["Edit", "Write", "NotebookEdit"]);
/** Folders whose files run code or steer agents. */
const RUNS_DIR_RE = /(?:^|\/)(?:\.git|\.claude|\.github|\.husky|\.githooks|\.vscode|node_modules|scripts)(?:\/|$)/i;
/** File names that run code, pick what gets installed, or steer agents. */
const RUNS_FILE_RE = /(?:^|\/)(?:package\.json|bunfig\.toml|[^/]*\.lockb?|[^/]*-lock\.(?:json|ya?ml)|npm-shrinkwrap\.json|[tj]sconfig[^/]*\.json|\.mcp\.json|claude[^/]*\.md|agents[^/]*\.md|\.env[^/]*|(?:gnu)?makefile|[^/]*\.sh)$/i;

/** `path` with its links resolved, through the nearest existing parent. A dangling link throws: where it writes is unknown. */
function realOf(path: string): string {
  for (let at = path, rest = ""; ; rest = join(basename(at), rest), at = dirname(at)) {
    if (lstatSync(at, { throwIfNoEntry: false })) return join(realpathSync(at), rest);
  }
}

/** The resolved target when it is a plain project file (a worktree under `.claude` is project code); null otherwise. */
function safeTarget(tool: string, input: Record<string, unknown>, cwd: string): string | null {
  const path = input.file_path ?? input.notebook_path;
  if (!EDIT_TOOLS.has(tool) || typeof path !== "string" || path.startsWith("~")) return null;
  const root = realpathSync(cwd);
  const named = resolve(root, path);
  const full = realOf(named);
  const inner = (p: string) => relative(root, p).split(sep).join("/").replace(/^\.claude\/worktrees\/[^/]+\//i, "");
  const rel = relative(root, full);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  // Both spellings: a link may carry a steering name, or point at a steering file.
  if ([inner(full), inner(named)].some((p) => RUNS_DIR_RE.test(p) || RUNS_FILE_RE.test(p))) return null;
  return isSecretPath(named) || isSecretPath(full) || isProtectionFile(full, root) ? null : full;
}

/** The target as it is now: where the path leads, and its mtime and size or "absent". Null when the call may not wait long. */
export function fileStamp(tool: string, input: Record<string, unknown>, cwd: string, log: (line: string) => void): string | null {
  try {
    const full = safeTarget(tool, input, cwd);
    if (full === null) return null;
    const stat = statSync(full, { throwIfNoEntry: false });
    return `${full}|${stat ? `${stat.mtimeMs}:${stat.size}` : "absent"}`;
  } catch (err) {
    log(`approval wait: cannot check a ${tool} call in ${cwd}, keeping the normal timeout: ${(err as Error).message}`);
    return null;
  }
}

/** What HEAD of the repository holding `cwd` says; "" outside a repository, null when it can't be read. */
export function branchOf(cwd: string, log: (line: string) => void = () => undefined): string | null {
  try {
    for (let dir = cwd; ; dir = dirname(dir)) {
      const dot = join(dir, ".git");
      const stat = statSync(dot, { throwIfNoEntry: false });
      if (stat) {
        const gitDir = stat.isDirectory() ? dot : resolve(dir, readFileSync(dot, "utf8").replace(/^gitdir:\s*/, "").trim());
        return readFileSync(join(gitDir, "HEAD"), "utf8").trim();
      }
      if (dirname(dir) === dir) return "";
    }
  } catch (err) {
    log(`approval wait: cannot read the branch of ${cwd}: ${(err as Error).message}`);
    return null;
  }
}

/** Why a late allow of this card must be a deny; null when the project and the file are as they were. */
export function lateRefusal(card: { tool: string; input: Record<string, unknown>; wait: CardWait }, log: (line: string) => void = () => undefined): string | null {
  const { cwd, branch, file } = card.wait;
  if (branchOf(cwd, log) !== branch) return "Nothing was run: the project's branch changed while this request waited. Ask again if it is still needed.";
  if (fileStamp(card.tool, card.input, cwd, log) !== file) return "Nothing was run: the file changed while this request waited. Ask again if it is still needed.";
  return null;
}
