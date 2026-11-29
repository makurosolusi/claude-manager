import { CliError } from "../cli.error.ts";
import type { ExtraPath, PolicyConfig } from "./policy.types.ts";

// `policy.extraPaths` (v2.3.0): per-row globs outside the project that count as in-project for read/edit. Compiled to
// regex sources in the snapshot so the hook never parses globs. The hard exclusions live in policy.eval.extra.ts.

/** The Claude config steward's row: the owner's CLAUDE.md files, memory, agents, commands and skills. */
export const DEFAULT_EXTRA_PATHS: Readonly<Record<string, readonly string[]>> = {
  steward: [
    "~/.claude/CLAUDE.md", "**/CLAUDE.md", "**/CLAUDE.local.md", "~/.claude/projects/*/memory/**",
    "~/.claude/agents/**", "~/.claude/commands/**", "~/.claude/skills/**",
  ],
};
export const EXTRA_PATHS_MAX = 32;
export const EXTRA_PATH_MAX_CHARS = 200;
const ANCHOR_RE = /^(?:~\/|\/|\*\*\/)/;
const DOTDOT_SEG_RE = /(?:^|\/)\.\.(?:\/|$)/;

// Throws a 400 CliError unless `list` is a valid glob list: ≤ 32 entries, anchored at `~/`, `/` or `**/`, no `..`, `[`, `{`, `\`.
export function assertExtraPaths(list: unknown, row = "row"): asserts list is string[] {
  if (!Array.isArray(list) || list.length > EXTRA_PATHS_MAX) throw new CliError(`${row}.extraPaths: expected at most ${EXTRA_PATHS_MAX} globs`);
  for (const g of list) {
    if (typeof g !== "string" || !g.trim() || g.length > EXTRA_PATH_MAX_CHARS) {
      throw new CliError(`${row}.extraPaths: each glob must be a non-empty string of at most ${EXTRA_PATH_MAX_CHARS} characters`);
    }
    if (!ANCHOR_RE.test(g)) throw new CliError(`${row}.extraPaths: "${g}" must start with ~/, / or **/`);
    if (DOTDOT_SEG_RE.test(g) || /[[\]{}\\\0]/.test(g)) throw new CliError(`${row}.extraPaths: "${g}" may not contain .., [ ], { } or \\`);
  }
}

/** Throws a 400 CliError unless `v` is a valid `policy.extraPaths` map. */
export function assertExtraPathsMap(v: unknown): asserts v is Record<string, string[]> {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new CliError("policy.extraPaths: expected an object of row → globs");
  for (const [row, list] of Object.entries(v)) assertExtraPaths(list, row);
}

/** The row's globs and where they came from; null when it has none. */
export function extraPathsOf(policy: Pick<PolicyConfig, "extraPaths"> | undefined, row: string): { globs: string[]; source: "preset" | "override" } | null {
  const own = policy?.extraPaths && Object.hasOwn(policy.extraPaths, row) ? policy.extraPaths[row] : undefined;
  if (Array.isArray(own)) return own.length ? { globs: [...own], source: "override" } : null;
  const def = Object.hasOwn(DEFAULT_EXTRA_PATHS, row) ? DEFAULT_EXTRA_PATHS[row] : undefined;
  return def ? { globs: [...def], source: "preset" } : null;
}

// Glob → anchored regex source: `**/` any dirs, trailing `/**` anything below, `*` one segment, `?` one char; `~` stays literal.
export function globToRe(glob: string): string {
  const body = glob.replace(/\*\*\/|\/\*\*$|\*\*|\*|\?|[.+^$()|]/g, (m) => {
    if (m === "**/") return "(?:.*/)?";
    if (m === "/**") return "(?:/.*)?";
    if (m === "**") return ".*";
    if (m === "*") return "[^/]*";
    if (m === "?") return "[^/]";
    return `\\${m}`;
  });
  return `^${body}$`;
}

export const compileExtraPaths = (globs: string[]): ExtraPath[] => globs.map((glob) => ({ glob, re: globToRe(glob) }));
