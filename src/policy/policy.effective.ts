import { CliError } from "../cli.error.ts";
import type { Config } from "../config/config.store.ts";
import { ownValue, resolveRoles } from "../roles/roles.registry.ts";
import { CAPABILITIES, isDecision, isPresetName, MAIN_ROW, presetRow, RECOMMENDED_PRESET, RESERVED_ROWS, UNKNOWN_ROW } from "./policy.presets.ts";
import { compileExtraPaths, extraPathsOf } from "./policy.extrapaths.ts";
import type { ExtraPath, PolicyMatrix, PolicyRow } from "./policy.types.ts";

// Kept out of policy.eval.ts so the hook's fast path never loads roles, config or role prompts.

/** Effective matrix rows: main, every enabled role, unknown (§2.2). Presets keep `push` at ask; an owner override may set allow. */
export function effectivePolicy(config: Config, skippedPresets: readonly string[] = []): PolicyRow[] {
  const policy = config.policy;
  // Absent policy previews the recommended preset; a present but invalid preset name falls back to the strictest.
  const preset = policy ? (isPresetName(policy.preset) ? policy.preset : "strict") : RECOMMENDED_PRESET;
  const overrides = policy?.overrides && typeof policy.overrides === "object" ? policy.overrides : {};
  const row = (name: string, kind: PolicyRow["kind"], tier?: Parameters<typeof presetRow>[3]): PolicyRow => {
    const base = presetRow(preset, name, kind, tier);
    const patch = ownValue(overrides, name);
    const cells = Object.fromEntries(CAPABILITIES.map((cap) => {
      const o = patch && typeof patch === "object" && Object.hasOwn(patch, cap) ? patch[cap] : undefined;
      return [cap, isDecision(o) ? { decision: o, source: "override" } : { decision: base[cap], source: "preset" }];
    })) as PolicyRow["cells"];
    const extra = extraPathsOf(policy, name);
    return extra ? { row: name, kind, cells, extraPaths: extra } : { row: name, kind, cells };
  };
  // A role named "main"/"unknown" would collide with a reserved row, so it gets no row and runs as `unknown`.
  // A preset install skipped (the owner's own agent file has its name) gets no row: that agent runs as `unknown`.
  const roles = resolveRoles(config).filter((r) => !RESERVED_ROWS.includes(r.name) && !(r.source === "preset" && skippedPresets.includes(r.name)));
  return [row(MAIN_ROW, "main"), ...roles.map((r) => row(r.name, r.source, r.tier)), row(UNKNOWN_ROW, "unknown")];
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

/** Snapshot `extraPaths` from effective rows: globs precompiled to regex sources; undefined when no row has any. */
export function extraPathsSnapshot(rows: PolicyRow[]): Record<string, ExtraPath[]> | undefined {
  const withPaths = rows.filter((r) => r.extraPaths);
  return withPaths.length ? Object.fromEntries(withPaths.map((r) => [r.row, compileExtraPaths(r.extraPaths!.globs)])) : undefined;
}

/** Snapshot `matrix` from effective rows. */
export const matrixOf = (rows: PolicyRow[]): PolicyMatrix =>
  Object.fromEntries(rows.map((r) => [r.row, Object.fromEntries(CAPABILITIES.map((c) => [c, r.cells[c].decision]))])) as PolicyMatrix;
