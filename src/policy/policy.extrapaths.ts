import { CliError } from "../cli.error.ts";
import type { ExtraPath, PolicyConfig } from "./policy.types.ts";

// `policy.extraPaths` (v2.3.0): per-row globs outside the project that count as in-project for read/edit. Compiled to
// regex sources in the snapshot so the hook never parses globs. The hard exclusions live in policy.eval.extra.ts.

// No row has any by default: the owner turns them on with `policy set-paths`.

/** The steward defaults of earlier 2.3.0 builds (CLAUDE.md and memory; before that, agents, commands and skills too). */
const CONFIG_SET = ["~/.claude/CLAUDE.md", "**/CLAUDE.md", "**/CLAUDE.local.md", "~/.claude/projects/*/memory/**"];
const OLD_STEWARD_DEFAULTS = [CONFIG_SET, [...CONFIG_SET, "~/.claude/agents/**", "~/.claude/commands/**", "~/.claude/skills/**"]];
const isOldDefault = (list: unknown): boolean => Array.isArray(list) && OLD_STEWARD_DEFAULTS.some((d) => d.length === list.length && d.every((g, i) => g === list[i]));
export const EXTRA_PATHS_MAX = 32;
export const EXTRA_PATH_MAX_CHARS = 200;
const ANCHOR_RE = /^(?:~\/|\/|\*\*\/)/;
const DOTDOT_SEG_RE = /(?:^|\/)\.\.(?:\/|$)/;
/** Globs that reach everything: `/`, `~`, `**`, or `~/` or `/` followed straight by `**`. */
const CATCH_ALL_RE = /^(?:\/|~|\*\*(?:\/\*\*)*)$|^(?:~\/|\/)\*\*/;

/** A stored `extraPaths` map with a steward list equal to an old default emptied; else `map` itself. */
export function migrateExtraPaths<T extends Record<string, string[]> | undefined>(map: T): T {
  const old = map && Object.hasOwn(map, "steward") && isOldDefault(map.steward);
  return old ? ({ ...map, steward: [] } as T) : map;
}

/** The list to store for an owner's choice: one spelled like an old default is kept in reverse order, so it is never migrated away. */
export const chosenExtraPaths = (list: readonly string[]): string[] => (isOldDefault(list) ? [...list].reverse() : [...list]);

// Throws a 400 CliError unless `list` is a valid glob list: ≤ 32 entries, anchored at `~/`, `/` or `**/`, no `..`, `[`, `{`, `\`.
export function assertExtraPaths(list: unknown, row = "row"): asserts list is string[] {
  if (!Array.isArray(list) || list.length > EXTRA_PATHS_MAX) throw new CliError(`${row}.extraPaths: expected at most ${EXTRA_PATHS_MAX} globs`);
  for (const g of list) {
    if (typeof g !== "string" || !g.trim() || g.length > EXTRA_PATH_MAX_CHARS) {
      throw new CliError(`${row}.extraPaths: each glob must be a non-empty string of at most ${EXTRA_PATH_MAX_CHARS} characters`);
    }
    if (!ANCHOR_RE.test(g)) throw new CliError(`${row}.extraPaths: "${g}" must start with ~/, / or **/`);
    if (DOTDOT_SEG_RE.test(g) || /[[\]{}\\\0]/.test(g)) throw new CliError(`${row}.extraPaths: "${g}" may not contain .., [ ], { } or \\`);
    if (CATCH_ALL_RE.test(g.trim())) throw new CliError(`${row}.extraPaths: "${g}" reaches everything; name the files or dirs instead`);
  }
}

/** Throws a 400 CliError unless `v` is a valid `policy.extraPaths` map. */
export function assertExtraPathsMap(v: unknown): asserts v is Record<string, string[]> {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new CliError("policy.extraPaths: expected an object of row → globs");
  for (const [row, list] of Object.entries(v)) assertExtraPaths(list, row);
}

/** The row's globs, all set by the owner; null when it has none. */
export function extraPathsOf(policy: Pick<PolicyConfig, "extraPaths"> | undefined, row: string): { globs: string[]; source: "override" } | null {
  const map = migrateExtraPaths(policy?.extraPaths);
  const own = map && Object.hasOwn(map, row) ? map[row] : undefined;
  return Array.isArray(own) && own.length ? { globs: [...own], source: "override" } : null;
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
