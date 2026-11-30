import { CliError } from "../cli.error.ts";
import type { Capability, Decision, PolicyConfig, Protect } from "./policy.types.ts";

export const CAPABILITIES: readonly Capability[] = ["read", "edit", "test", "shell", "web", "agents", "git", "push", "mcp", "secrets", "control", "delete"];
export const DECISIONS: readonly Decision[] = ["allow", "ask", "deny", "default"];
export const PROTECT_MODES: readonly Protect[] = ["ask", "manager", "off"];
/** What protection `ask` and `manager` ask about when the owner set no cell; `control` is changing the protection itself. */
export const GUARDED_CAPS: readonly Capability[] = ["push", "delete", "secrets", "control"];

/** The owner's own session (no `agent_id`). */
export const MAIN_ROW = "main";
/** Built-ins, plugin, external, disabled and shadowed agents. */
export const UNKNOWN_ROW = "unknown";
export const RESERVED_ROWS: readonly string[] = [MAIN_ROW, UNKNOWN_ROW];

/** `bunx --no-install`: plain `bunx tsc` without typescript installed downloads and runs the unrelated npm package `tsc`. */
export const DEFAULT_TEST_COMMANDS: readonly string[] = [
  "bun test", "bun run test", "bun run build", "bunx --no-install tsc", "npm test", "npm run test", "npm run build",
  "pnpm test", "yarn test", "cargo test", "go test", "pytest",
];
export const TEST_COMMANDS_MAX = 32;
export const TEST_COMMAND_MAX_CHARS = 80;
/** Characters that make a Bash command compound; refused in `testCommands`. */
export const SHELL_META_RE = /[;&|<>$`()\n\r]/;

export const isCapability = (v: unknown): v is Capability => typeof v === "string" && (CAPABILITIES as string[]).includes(v);
export const isDecision = (v: unknown): v is Decision => typeof v === "string" && (DECISIONS as string[]).includes(v);
export const isProtect = (v: unknown): v is Protect => typeof v === "string" && (PROTECT_MODES as string[]).includes(v);

/** Throws a 400 CliError unless `cells` is a valid row patch (known capabilities and decisions). */
export function assertCells(cells: unknown, row = "row"): asserts cells is Partial<Record<Capability, Decision>> {
  if (!cells || typeof cells !== "object" || Array.isArray(cells)) throw new CliError(`${row}: expected an object of capability → decision`);
  for (const [cap, decision] of Object.entries(cells)) {
    if (!isCapability(cap)) throw new CliError(`${row}: unknown capability "${cap}". Known: ${CAPABILITIES.join(", ")}`);
    if (!isDecision(decision)) throw new CliError(`${row}.${cap}: bad decision "${String(decision)}". Use ${DECISIONS.join(", ")}`);
  }
}

/** Throws a 400 CliError unless every override row passes `assertCells`. */
export function assertOverrides(overrides: unknown): asserts overrides is PolicyConfig["overrides"] {
  if (!overrides || typeof overrides !== "object" || Array.isArray(overrides)) throw new CliError("overrides: expected an object");
  for (const [row, cells] of Object.entries(overrides)) assertCells(cells, row);
}

/** Throws a 400 CliError unless `list` is a valid `testCommands` value (≤ 32 entries, ≤ 80 chars, no shell metacharacters). */
export function assertTestCommands(list: unknown): asserts list is string[] {
  if (!Array.isArray(list) || list.length > TEST_COMMANDS_MAX) throw new CliError(`testCommands: expected at most ${TEST_COMMANDS_MAX} strings`);
  for (const cmd of list) {
    if (typeof cmd !== "string" || !cmd.trim() || cmd.length > TEST_COMMAND_MAX_CHARS) {
      throw new CliError(`testCommands: each entry must be a non-empty string of at most ${TEST_COMMAND_MAX_CHARS} characters`);
    }
    if (SHELL_META_RE.test(cmd) || cmd.includes("'")) throw new CliError(`testCommands: "${cmd}" contains shell metacharacters`);
  }
}
