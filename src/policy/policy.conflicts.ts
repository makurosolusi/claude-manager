import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { claudeDir } from "../app.paths.ts";
import { displayPath } from "../claude/path.display.ts";
import { MANAGER_AGENT } from "../managers/manager.kind.ts";
import { absDir } from "./policy.eval.paths.ts";
import { nodePolicyFs, selectRow } from "./policy.eval.ts";
import { capsIn } from "./policy.handback.ts";
import { MAIN_ROW } from "./policy.presets.ts";
import type { Capability, Decision, HookInput, PolicyEnv, PolicySnapshot } from "./policy.types.ts";

// CLAUDE.md vs matrix (v2.2.0): rule lines in the owner's CLAUDE.md files that contradict the manager's matrix row.
// Plain regexes per line; light enough for the SessionStart hook.

/** A rule line that disagrees with the matrix. `info`: worth knowing, nothing to fix (browser rules have no cell). */
export interface Conflict { file: string; line: number; quote: string; cap: Capability; cell: Decision; info?: true }

type Kind = "restricts" | "grants" | "browser";
interface Hit { line: number; quote: string; kind: Kind; caps: Capability[] }

const RESTRICT_RE = new RegExp([
  "don'?t", "do not", "never", "jangan", "dilarang", "larangan", "forbidden", "not allowed", "unless", "only when", "only if", "only on",
  "kecuali", "hanya (bila|atas|jika|kalau)", "butuh perintah", "needs? (an? )?(explicit )?(order|command|approval|permission)",
  "wait for (approval|confirmation|the owner)", "tunggu konfirmasi",
].map((p) => `\\b${p}\\b`).join("|"), "i");
const GRANT_RE = /\b(bebas|boleh langsung|free to|you may|allowed to|without asking|no need to ask|tanpa (perlu )?izin)\b/i;
const BROWSER_RE = /\b(browser|playwright)\b/i;
/** A restriction is checked only for the caps the owner's rules usually hold back. */
const RESTRICTED_CAPS: Capability[] = ["push", "git"];
const QUOTE_MAX = 80;
const CONTEXT_QUOTE_MAX = 60;
/** SessionStart block cap: a reminder, not a second CLAUDE.md. */
export const CONFLICT_CONTEXT_MAX_CHARS = 600;
const CELL_LABEL: Record<Decision, string> = { allow: "Allow", ask: "Ask", deny: "Block", default: "Default" };

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
const clean = (line: string) => line.replace(/[*_`>#]+/g, "").replace(/^\s*([-+]|\d+\.)\s+/, "").replace(/\s+/g, " ").trim();

/** Rule hits of one file's text; fenced code blocks are skipped. */
export function scanText(text: string): Hit[] {
  const hits: Hit[] = [];
  let fenced = false;
  text.split("\n").forEach((raw, i) => {
    if (/^\s*(```|~~~)/.test(raw)) fenced = !fenced;
    if (fenced || !raw.trim() || /^\s*#/.test(raw)) return;
    const quote = clip(clean(raw), QUOTE_MAX);
    const restricts = RESTRICT_RE.test(raw);
    if (restricts && BROWSER_RE.test(raw)) hits.push({ line: i + 1, quote, kind: "browser", caps: ["web"] });
    const caps = capsIn(raw);
    if (!caps.length) return;
    if (restricts) {
      const held = caps.filter((c) => RESTRICTED_CAPS.includes(c));
      if (held.length) hits.push({ line: i + 1, quote, kind: "restricts", caps: held });
    } else if (GRANT_RE.test(raw)) hits.push({ line: i + 1, quote, kind: "grants", caps });
  });
  return hits;
}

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
  const tail = " The matrix is the owner's newest decision — follow it.";
  let text = "";
  for (const c of conflicts.filter((x) => !x.info)) {
    const line = `Your CLAUDE.md says '${clip(c.quote, CONTEXT_QUOTE_MAX)}' (${c.file}:${c.line}); the matrix gives you ${c.cap}: ${CELL_LABEL[c.cell]}.`;
    if (text.length + line.length + 1 + tail.length > CONFLICT_CONTEXT_MAX_CHARS) break;
    text += (text ? " " : "") + line;
  }
  return text ? text + tail : "";
}
