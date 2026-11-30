import { CliError } from "../cli.error.ts";
import type { Config } from "../config/config.store.ts";
import { ownValue, resolveRoles } from "../roles/roles.registry.ts";
import { CAPABILITIES, GUARDED_CAPS, isDecision, MAIN_ROW, RESERVED_ROWS, UNKNOWN_ROW } from "./policy.presets.ts";
import type { Capability, Decision, PolicyMatrix, PolicyRow, Protect } from "./policy.types.ts";

// Kept out of policy.eval.ts so the hook's fast path never loads roles, config or role prompts.

/** What a cell the owner didn't set does: the guarded ones ask while protection is on, the rest is left to Claude Code. */
const ruleOf = (protect: Protect | undefined, cap: Capability): Decision =>
  protect && protect !== "off" && GUARDED_CAPS.includes(cap) ? "ask" : "default";

/** Effective rows: main, every enabled role, unknown. A cell is the owner's override or the mode's rule. */
export function effectivePolicy(config: Config, skippedPresets: readonly string[] = []): PolicyRow[] {
  const policy = config.policy;
  const overrides = policy?.overrides && typeof policy.overrides === "object" ? policy.overrides : {};
  const row = (name: string, kind: PolicyRow["kind"]): PolicyRow => {
    const patch = ownValue(overrides, name);
    const cells = Object.fromEntries(CAPABILITIES.map((cap) => {
      const o = patch && typeof patch === "object" && Object.hasOwn(patch, cap) ? patch[cap] : undefined;
      return [cap, isDecision(o) ? { decision: o, source: "override" } : { decision: ruleOf(policy?.protect, cap), source: "preset" }];
    })) as PolicyRow["cells"];
    return { row: name, kind, cells };
  };
  // A role named "main"/"unknown" would collide with a reserved row, so it gets no row and runs as `unknown`.
  // A preset install skipped (the owner's own agent file has its name) gets no row: that agent runs as `unknown`.
  const roles = resolveRoles(config).filter((r) => !RESERVED_ROWS.includes(r.name) && !(r.source === "preset" && skippedPresets.includes(r.name)));
  return [row(MAIN_ROW, "main"), ...roles.map((r) => row(r.name, r.source)), row(UNKNOWN_ROW, "unknown")];
}

/** 404 unless `row` is main, an enabled role or unknown; 409 for a preset install skipped (`skippedPresets` of the manifest). */
export function assertRow(config: Config, row: string, skipped: readonly string[] = []): void {
  if (effectivePolicy(config, skipped).some((r) => r.row === row)) return;
  if (effectivePolicy(config).some((r) => r.row === row)) throw new CliError(skippedRowError(row), 1, "conflict");
  throw new CliError(`unknown policy row "${row}". Rows: main, your enabled roles, unknown`, 1, "not_found");
}

/** Why a skipped preset's row can't be set. */
export const skippedRowError = (row: string): string =>
  `"${row}" has no policy row: your own agent file has that name, so the preset is not installed and your agent uses the unknown row. Set "unknown" instead, or rename your agent and run "claude-manager install"`;

/** Snapshot `matrix`: the owner's cells only, with every row present. */
export const matrixOf = (rows: PolicyRow[]): PolicyMatrix =>
  Object.fromEntries(rows.map((r) => [r.row, Object.fromEntries(CAPABILITIES.filter((c) => r.cells[c].source === "override").map((c) => [c, r.cells[c].decision]))]));
