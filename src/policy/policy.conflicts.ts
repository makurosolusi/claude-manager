import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { claudeDir } from "../app.paths.ts";
import { displayPath } from "../claude/path.display.ts";
import { MANAGER_AGENT } from "../managers/manager.kind.ts";
import { absDir } from "./policy.eval.paths.ts";
import { nodePolicyFs, selectRow } from "./policy.eval.ts";
import { clip, type Hit, scanText } from "./policy.conflicts.scan.ts";
import { MAIN_ROW } from "./policy.presets.ts";
import type { Capability, Decision, HookInput, PolicyEnv, PolicySnapshot } from "./policy.types.ts";

// CLAUDE.md vs matrix (v2.3.0): rule lines in the owner's CLAUDE.md files that contradict the manager's matrix row.
// The line scanner is policy.conflicts.scan.ts.

/** A rule line that disagrees with the matrix. `info`: worth knowing, nothing to fix (browser rules have no cell). */
export interface Conflict { file: string; line: number; quote: string; cap: Capability; cell: Decision; info?: true }

const CONTEXT_QUOTE_MAX = 60;
/** SessionStart block cap: a reminder, not a second CLAUDE.md. */
export const CONFLICT_CONTEXT_MAX_CHARS = 600;
/** Closes the block: the matrix settles permission only, so a manager never reads it as leave to drop other rules. */
const CONTEXT_TAIL = " The matrix only settles whether an action is permitted; every other CLAUDE.md rule (quality, privacy, security, review, release timing) still applies. Allow is not an instruction to act.";
const CELL_LABEL: Record<Decision, string> = { allow: "Allow", ask: "Ask", deny: "Block", default: "Default" };

// ponytail: per-process cache by mtime+size; a SessionStart hook is a fresh process, so it re-reads (3 small files, < 1 ms).
const cache = new Map<string, { stamp: string; hits: Hit[] }>();

function hitsOf(path: string): Hit[] {
  let stamp: string;
  try {
    const st = statSync(path);
    stamp = `${st.mtimeMs}:${st.size}`;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT" || (err as NodeJS.ErrnoException).code === "ENOTDIR") return [];
    throw new Error(`scan ${path}: ${(err as Error).message}`, { cause: err });
  }
  const hit = cache.get(path);
  if (hit?.stamp === stamp) return hit.hits;
  const hits = scanText(readFileSync(path, "utf8"));
  cache.set(path, { stamp, hits });
  return hits;
}

/** The owner's user-scope CLAUDE.md, then the project's CLAUDE.md files (when a project dir is known). */
export function ruleFiles(projectDir: string | undefined): string[] {
  const files = [join(claudeDir(), "CLAUDE.md")];
  if (projectDir) files.push(join(projectDir, "CLAUDE.md"), join(projectDir, ".claude", "CLAUDE.md"), join(projectDir, "CLAUDE.local.md"));
  return files;
}

/** The row a manager's main session reads when no hook input names it: `manager` (if the matrix has it and mainUsesAgentRow), else main. */
export const managerRow = (snap: PolicySnapshot): string =>
  snap.mainUsesAgentRow !== false && Object.hasOwn(snap.matrix, MANAGER_AGENT) ? MANAGER_AGENT : MAIN_ROW;

/** Every rule line in `files` that contradicts `row` of the matrix. */
export function findConflicts(snap: PolicySnapshot, row: string, files: string[]): Conflict[] {
  const cells = Object.hasOwn(snap.matrix, row) ? (snap.matrix[row] as Record<string, Decision | undefined>) : {};
  const cellOf = (cap: Capability): Decision => (Object.hasOwn(cells, cap) && cells[cap]) || "default";
  const out: Conflict[] = [];
  for (const path of files) {
    for (const h of hitsOf(path)) {
      const want: Decision = h.kind === "grants" ? "deny" : "allow";
      for (const cap of h.caps.filter((c) => cellOf(c) === want)) {
        out.push({ file: displayPath(path), line: h.line, quote: h.quote, cap, cell: want, ...(h.kind === "browser" ? { info: true as const } : {}) });
      }
    }
  }
  return out;
}

/** The SessionStart block for one manager session: its row as `decide` picks it, its project's CLAUDE.md files. */
export function sessionConflictContext(snap: PolicySnapshot | null, input: HookInput, env: PolicyEnv): string {
  if (!snap) return "";
  const project = env.CLAUDE_PROJECT_DIR || absDir(input.cwd);
  return conflictContext(findConflicts(snap, selectRow(input, snap, nodePolicyFs, env, absDir(input.cwd)), ruleFiles(project)));
}

/** SessionStart reminder, at most CONFLICT_CONTEXT_MAX_CHARS; "" when nothing to fix. */
export function conflictContext(conflicts: Conflict[]): string {
  let text = "";
  for (const c of conflicts.filter((x) => !x.info)) {
    const line = `Your CLAUDE.md says '${clip(c.quote, CONTEXT_QUOTE_MAX)}' (${c.file}:${c.line}); the matrix gives you ${c.cap}: ${CELL_LABEL[c.cell]}.`;
    if (text.length + line.length + 1 + CONTEXT_TAIL.length > CONFLICT_CONTEXT_MAX_CHARS) break;
    text += (text ? " " : "") + line;
  }
  return text ? text + CONTEXT_TAIL : "";
}
