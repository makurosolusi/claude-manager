// TODO(web): the Policy page still speaks of 2.x presets, flags and outside paths, which no longer exist. These names
// keep it compiling until it is rebuilt around the protection mode; then delete this file and the Legacy types in
// server/policy.types.ts.
import { CAPABILITIES } from "../../policy/policy.presets.ts";
import type { Capability, Decision } from "../../policy/policy.types.ts";
import type { PresetName } from "../../server/policy.types.ts";

export const PRESET_NAMES: readonly PresetName[] = ["strict", "balanced", "autonomous"];
export const RECOMMENDED_PRESET: PresetName = "balanced";
export const PRESET_LABEL: Record<PresetName, string> = { strict: "Strict", balanced: "Balanced", autonomous: "Autonomous" };
export const isPresetName = (v: unknown): v is PresetName => PRESET_NAMES.includes(v as PresetName);
export const presetRow = (..._row: unknown[]) => Object.fromEntries(CAPABILITIES.map((c) => [c, "default"])) as Record<Capability, Decision>;
export const NIGHT_CAPS: Record<PresetName, readonly Capability[]> = { strict: [], balanced: ["git"], autonomous: ["git"] };
export const HIGH_RISK_CAPS: readonly Capability[] = ["push", "secrets", "control", "delete"];
export const ownerHeld = (cell: (cap: "push" | "delete") => string): string[] =>
  [...(cell("push") === "allow" ? [] : ["push"]), ...(cell("delete") === "allow" ? [] : ["recursive delete"])];
export const migrateExtraPaths = <T extends Record<string, string[]> | undefined>(map: T): T => map;
