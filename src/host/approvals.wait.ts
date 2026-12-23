import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isSecretPath } from "../policy/policy.eval.paths.ts";
import { isProtectionFile } from "../policy/policy.three.ts";
import { type FsResult, safeLstat, safeRead, safeRealpath, safeStat } from "./fs.safe.ts";

// Which helper cards may wait long for the owner (#431), and when a late yes no longer counts. This loosens a strict
// rule, so every doubt answers "no": the card then keeps the normal timeout. The paths come from a helper and may sit on
// a dead mount, so every look goes through fs.safe: it never blocks the host and gives up after its time cap.

/** What a long-waiting card remembers from the moment it was made: the manager folder, its branch and the target file. */
export interface CardWait { cwd: string; branch: string; file: string }

const EDIT_TOOLS = new Set(["Edit", "Write", "NotebookEdit"]);
/** Folders whose files run code or steer agents. */
const RUNS_DIR_RE = /(?:^|\/)(?:\.git|\.claude|\.github|\.husky|\.githooks|\.vscode|node_modules|scripts)(?:\/|$)/i;
/** File names that run code, pick what gets installed, or steer agents. */
const RUNS_FILE_RE = /(?:^|\/)(?:package\.json|bunfig\.toml|[^/]*\.lockb?|[^/]*-lock\.(?:json|ya?ml)|npm-shrinkwrap\.json|[tj]sconfig[^/]*\.json|\.mcp\.json|claude[^/]*\.md|agents[^/]*\.md|\.env[^/]*|(?:gnu)?makefile|[^/]*\.sh)$/i;

/** A late allow that could not be checked, or that nobody checked. */
export const UNCHECKED ="Nothing was run: the project could not be checked in time. Ask again if it is still needed.";

/** The value of an fs.safe answer; null when there is nothing there. Anything else (no answer in time, refused) throws. */
function found<T>(r: FsResult<T>, path: string): T | null {
  if (r.ok) return r.value;
  if (r.reason === "missing") return null;
  throw new Error(`${path} can't be checked (${r.reason}${r.code ? `, ${r.code}` : ""})`);
}

function must<T>(r: FsResult<T>, path: string): T {
  const value = found(r, path);
  if (value === null) throw new Error(`${path} is missing`);
  return value;
}

/** `path` with its links resolved, through the nearest existing parent. A dangling link throws: where it writes is unknown. */
async function realOf(path: string): Promise<string> {
  for (let at = path, rest = ""; ; rest = join(basename(at), rest), at = dirname(at)) {
    if (found(await safeLstat(at), at) !== null) return join(must(await safeRealpath(at), at), rest);
    if (dirname(at) === at) throw new Error(`${path} has no existing parent`);
  }
}

/** The resolved target when it is a plain project file (a worktree under `.claude` is project code); null otherwise. */
async function safeTarget(tool: string, input: Record<string, unknown>, cwd: string): Promise<string | null> {
  const path = input.file_path ?? input.notebook_path;
  if (!EDIT_TOOLS.has(tool) || typeof path !== "string" || path.startsWith("~")) return null;
  const root = must(await safeRealpath(cwd), cwd);
  const named = resolve(root, path);
  const full = await realOf(named);
  const inner = (p: string) => relative(root, p).split(sep).join("/").replace(/^\.claude\/worktrees\/[^/]+\//i, "");
  const rel = relative(root, full);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return null;
  // Both spellings: a link may carry a steering name, or point at a steering file.
  if ([inner(full), inner(named)].some((p) => RUNS_DIR_RE.test(p) || RUNS_FILE_RE.test(p))) return null;
  return isSecretPath(named) || isSecretPath(full) || isProtectionFile(full, root) ? null : full;
}

/** As `fileStamp`, but a path that can't be checked throws. */
async function stampOf(tool: string, input: Record<string, unknown>, cwd: string): Promise<string | null> {
  const full = await safeTarget(tool, input, cwd);
  if (full === null) return null;
  const stat = found(await safeStat(full), full);
  return `${full}|${stat ? `${stat.mtimeMs}:${stat.size}` : "absent"}`;
}

/** The target as it is now: where the path leads, and its mtime and size or "absent". Null when the call may not wait long. */
export async function fileStamp(tool: string, input: Record<string, unknown>, cwd: string, log: (line: string) => void): Promise<string | null> {
  try {
    return await stampOf(tool, input, cwd);
  } catch (err) {
    log(`approval wait: cannot check a ${tool} call in ${cwd}, keeping the normal timeout: ${(err as Error).message}`);
    return null;
  }
}

/** What HEAD of the repository holding `cwd` says; "" outside a repository, null when it can't be read. */
export async function branchOf(cwd: string, log: (line: string) => void = () => undefined): Promise<string | null> {
  try {
    for (let dir = cwd; ; dir = dirname(dir)) {
      const dot = join(dir, ".git");
      const stat = found(await safeStat(dot), dot);
      if (stat) {
        const gitDir = stat.kind === "dir" ? dot : resolve(dir, must(await safeRead(dot), dot).replace(/^gitdir:\s*/, "").trim());
        const head = join(gitDir, "HEAD");
        return must(await safeRead(head), head).trim();
      }
      if (dirname(dir) === dir) return "";
    }
  } catch (err) {
    log(`approval wait: cannot read the branch of ${cwd}: ${(err as Error).message}`);
    return null;
  }
}

/** Why a late allow of this card must be a deny; null when the project and the file are as they were. */
export async function lateRefusal(card: { tool: string; input: Record<string, unknown>; wait: CardWait }, log: (line: string) => void = () => undefined): Promise<string | null> {
  const { cwd, branch, file } = card.wait;
  const now = await branchOf(cwd, log);
  if (now === null) return UNCHECKED;
  if (now !== branch) return "Nothing was run: the project's branch changed while this request waited. Ask again if it is still needed.";
  try {
    if (await stampOf(card.tool, card.input, cwd) === file) return null;
  } catch (err) {
    log(`approval wait: cannot check a late allow of ${card.tool} in ${cwd}: ${(err as Error).message}`);
    return UNCHECKED;
  }
  return "Nothing was run: the file changed while this request waited. Ask again if it is still needed.";
}
