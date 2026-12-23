import { lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isSecretPath } from "../policy/policy.eval.paths.ts";
import { isPlainDevLine } from "../policy/policy.plain.line.ts";
import { callRunsSecret } from "../policy/policy.runs.secret.ts";
import { shellCalls } from "../policy/policy.shell.ts";
import { fileOperands, isProtectionFile, touchesSecret } from "../policy/policy.three.ts";

// Which helper cards may wait long for the owner (#431), and when a late yes no longer counts. This loosens a strict
// rule, so every doubt answers "no": the card then keeps the normal timeout.

/** What a long-waiting card remembers: the manager folder and its branch when the card was made. */
export interface CardWait { cwd: string; branch: string }

const EDIT_TOOLS = new Set(["Edit", "Write", "NotebookEdit"]);
const MINUTE_MS = 60_000;

/** `path` with its links resolved, through the nearest existing parent. A dangling link throws: where it writes is unknown. */
function realOf(path: string): string {
  for (let at = path, rest = ""; ; rest = join(basename(at), rest), at = dirname(at)) {
    if (lstatSync(at, { throwIfNoEntry: false })) return join(realpathSync(at), rest);
  }
}

/** A file inside the project that is no secret, no protection file and not under `.git` or `.claude` (a worktree there is project code). */
function safeEdit(path: string, cwd: string): boolean {
  if (path.startsWith("~")) return false;
  const named = resolve(cwd, path);
  const full = realOf(named);
  const rel = relative(realpathSync(cwd), full);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return false;
  const inner = rel.split(sep).join("/").replace(/^\.claude\/worktrees\/[^/]+\//i, "");
  if (/(?:^|\/)\.(?:git|claude)(?:\/|$)/i.test(inner)) return false;
  return !isSecretPath(named) && !isSecretPath(full) && !isProtectionFile(full, cwd);
}

/** An allow-listed developer line (readers, tests, type check) with no git, no secret file and no file pattern. */
function safeCommand(command: string, cwd: string): boolean {
  const calls = shellCalls(command);
  return calls.length > 0 && isPlainDevLine(command, calls) && calls.every((c) =>
    c.raw[0] !== "git" && !touchesSecret(c) && !callRunsSecret(c, cwd) && !fileOperands(c).some((f) => /[*?[]/.test(f)));
}

/** True when a helper's call is harmless enough to wait long for the owner. */
export function longWait(tool: string, input: Record<string, unknown>, cwd: string, log: (line: string) => void): boolean {
  try {
    if (tool === "Bash") return typeof input.command === "string" && safeCommand(input.command, cwd);
    const path = input.file_path ?? input.notebook_path;
    return EDIT_TOOLS.has(tool) && typeof path === "string" && safeEdit(path, cwd);
  } catch (err) {
    log(`approval wait: cannot classify a ${tool} call in ${cwd}, keeping the normal timeout: ${(err as Error).message}`);
    return false;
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

/** Why an allow given later than `afterMin` must be a deny; null when it stands. */
export function lateRefusal(card: { createdAt: string; wait: CardWait }, by: string, now: Date, afterMin: number): string | null {
  if (now.getTime() - Date.parse(card.createdAt) <= afterMin * MINUTE_MS) return null;
  if (by.startsWith("manager:")) return `Nothing was run: after ${afterMin} minutes only the owner can allow this, not a manager. Ask again if it is still needed.`;
  if (branchOf(card.wait.cwd) !== card.wait.branch) return "Nothing was run: the project's branch changed while this request waited. Ask again if it is still needed.";
  return null;
}
