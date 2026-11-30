import { CliError } from "../cli.error.ts";
import type { Tier } from "../config/config.store.ts";
import type { Capability, Decision, PolicyConfig, PresetName } from "./policy.types.ts";

export const CAPABILITIES: readonly Capability[] = ["read", "edit", "test", "shell", "web", "agents", "git", "push", "mcp", "secrets", "control", "delete"];
export const DECISIONS: readonly Decision[] = ["allow", "ask", "deny", "default"];
export const PRESET_NAMES: readonly PresetName[] = ["strict", "balanced", "autonomous"];
export const RECOMMENDED_PRESET: PresetName = "balanced";
export const PRESET_LABEL: Record<PresetName, string> = { strict: "Strict", balanced: "Balanced", autonomous: "Autonomous" };

/** The owner's own session (no `agent_id`). */
export const MAIN_ROW = "main";
/** Built-ins, plugin, external, disabled and shadowed agents. */
export const UNKNOWN_ROW = "unknown";
export const RESERVED_ROWS: readonly string[] = [MAIN_ROW, UNKNOWN_ROW];

/**
 * Capabilities only the owner may set to `allow` (Policy page, PATCH /api/policy, `policy set`): agents can't request
 * it, triage never judges it, suggestions never propose it and presets never give it (§4.4). `decide` treats them like
 * any other cell.
 */
export const OWNER_ONLY_CAPS: readonly Capability[] = ["push", "secrets", "control", "delete"];

/** `bunx --no-install`: plain `bunx tsc` without typescript installed downloads and runs the unrelated npm package `tsc`. */
export const DEFAULT_TEST_COMMANDS: readonly string[] = [
  "bun test", "bun run test", "bun run build", "bunx --no-install tsc", "npm test", "npm run test", "npm run build",
  "pnpm test", "yarn test", "cargo test", "go test", "pytest",
];
export const TEST_COMMANDS_MAX = 32;
export const TEST_COMMAND_MAX_CHARS = 80;
/** Characters that make a Bash command compound (§3 step 4); also refused in `testCommands`. */
export const SHELL_META_RE = /[;&|<>$`()\n\r]/;

export const SECRET_DENY_RULES: readonly string[] = [
  "Read(**/.env)", "Read(**/.env.*)", "Edit(**/.env)", "Edit(**/.env.*)", "Read(**/*.pem)", "Read(**/*.key)",
  "Read(**/*.p12)", "Read(**/*.pfx)", "Read(**/.envrc)", "Read(~/.ssh/**)", "Read(~/.aws/**)", "Read(**/credentials.json)",
  "Read(**/service-account.json)", "Read(**/*.env)", "Edit(**/*.env)", "Read(**/.envrc.*)", "Read(**/*credentials.json)",
  "Read(**/*service-account.json)",
];

type Cells = Partial<Record<Capability, Decision>>;
/** Preset templates; a role row is picked by preset role name, a custom role by its tier (§2.2 table). */
type Template = "manager" | "analyst" | "coder" | "reviewer" | "writer" | "steward" | "releaser";

/** The manager looks itself (quick shell checks) and delegates the work: edit stays `default`, so it never edits by default. */
const MANAGER: Cells = { read: "allow", agents: "allow", shell: "allow" };
/**
 * The Claude config steward, the same in every preset: it reads and edits in the project and the paths the owner
 * turned on (its `extraPaths`, none by default), asks its manager for shell, and never gets secrets or host control. Git, web, agents and mcp stay
 * `default` (its manager decides), push and delete keep the owner default (ask).
 */
const STEWARD: Cells = { read: "allow", edit: "allow", shell: "ask", secrets: "deny", control: "deny" };
/**
 * The releaser, the same in every preset: it reads, tests, runs shell and local git, never edits, never gets secrets or
 * host control. Push and delete keep the owner default (ask); an owner release order lifts push. Web, agents and mcp stay `default`.
 */
const RELEASER: Cells = { read: "allow", edit: "deny", test: "allow", shell: "allow", git: "allow", secrets: "deny", control: "deny" };
const PRESETS: Record<PresetName, Record<Template, Cells>> = {
  strict: {
    manager: { ...MANAGER, shell: "ask" },
    analyst: { read: "allow", web: "ask", edit: "deny", shell: "deny" },
    coder: { read: "allow", edit: "ask", test: "ask", shell: "ask", web: "ask", agents: "ask", git: "ask", mcp: "ask" },
    reviewer: { read: "allow", test: "ask", edit: "deny" },
    writer: { read: "allow", edit: "ask" },
    steward: STEWARD,
    releaser: RELEASER,
  },
  balanced: {
    manager: MANAGER,
    analyst: { read: "allow", web: "allow", edit: "deny", shell: "deny" },
    coder: { read: "allow", edit: "allow", test: "allow", git: "ask", shell: "ask", web: "ask" },
    reviewer: { read: "allow", test: "allow", edit: "deny", shell: "ask" },
    writer: { read: "allow", edit: "allow", shell: "deny" },
    steward: STEWARD,
    releaser: RELEASER,
  },
  autonomous: {
    manager: MANAGER,
    analyst: { read: "allow", web: "allow" },
    coder: { read: "allow", edit: "allow", test: "allow", git: "allow", shell: "allow", web: "allow" },
    reviewer: { read: "allow", test: "allow", shell: "allow", edit: "deny" },
    writer: { read: "allow", edit: "allow", web: "allow" },
    steward: STEWARD,
    releaser: RELEASER,
  },
};
const ROLE_TEMPLATE: Record<string, Template> = {
  manager: "manager", architect: "analyst", researcher: "analyst", coder: "coder", reviewer: "reviewer", writer: "writer", steward: "steward", releaser: "releaser",
};
const TIER_TEMPLATE: Record<Tier, Template> = { think: "analyst", work: "coder", basic: "writer" };

/** Every row's defaults for the owner caps (every preset row asks before `rm -r`); owner overrides change them like any cell. */
const OWNER_DEFAULTS: Cells = { push: "ask", secrets: "deny", control: "ask", delete: "ask" };
/** Full row with every capability filled: unlisted cells `default`, the owner caps from OWNER_DEFAULTS (a template may only tighten them to deny). */
const fill = (cells: Cells): Record<Capability, Decision> =>
  Object.fromEntries(CAPABILITIES.map((c) => [c, cells[c] === "deny" ? "deny" : OWNER_DEFAULTS[c] ?? cells[c] ?? "default"])) as Record<Capability, Decision>;

/** Preset row for main/unknown, a preset role (by name) or a custom role (by tier). */
export function presetRow(preset: PresetName, row: string, kind: "main" | "preset" | "custom" | "unknown", tier?: Tier): Record<Capability, Decision> {
  if (kind === "main" || kind === "unknown") return fill({});
  const template = kind === "preset" && Object.hasOwn(ROLE_TEMPLATE, row) ? ROLE_TEMPLATE[row] : tier ? TIER_TEMPLATE[tier] : undefined;
  return fill(template ? PRESETS[preset][template] : {});
}

export const isCapability = (v: unknown): v is Capability => typeof v === "string" && (CAPABILITIES as string[]).includes(v);
export const isDecision = (v: unknown): v is Decision => typeof v === "string" && (DECISIONS as string[]).includes(v);
export const isPresetName = (v: unknown): v is PresetName => typeof v === "string" && (PRESET_NAMES as string[]).includes(v);
/** Throws a 400 CliError unless `cells` is a valid row patch (known capabilities and decisions). */
export function assertCells(cells: unknown, row = "row"): asserts cells is Cells {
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

/** Throws a 400 CliError unless `list` is a valid `testCommands` value (§2.2: ≤ 32 entries, ≤ 80 chars, no shell metacharacters). */
export function assertTestCommands(list: unknown): asserts list is string[] {
  if (!Array.isArray(list) || list.length > TEST_COMMANDS_MAX) throw new CliError(`testCommands: expected at most ${TEST_COMMANDS_MAX} strings`);
  for (const cmd of list) {
    if (typeof cmd !== "string" || !cmd.trim() || cmd.length > TEST_COMMAND_MAX_CHARS) {
      throw new CliError(`testCommands: each entry must be a non-empty string of at most ${TEST_COMMAND_MAX_CHARS} characters`);
    }
    if (SHELL_META_RE.test(cmd) || cmd.includes("'")) throw new CliError(`testCommands: "${cmd}" contains shell metacharacters`);
  }
}
