import { CliError } from "../cli.error.ts";
import { assertOverrides, isProtect, PROTECT_MODES } from "./policy.presets.ts";
import type { ActivePreset, CustomPreset, PresetsConfig } from "./policy.types.ts";
import { builtin, modeOf, MODES, nameProblem, NOTES_MAX } from "./preset.builtin.ts";

// Validation of `policy.presets`, run on every policy write.

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const bad = (what: string) => new CliError(`policy.presets: ${what}`);

function assertCustom(list: unknown): asserts list is CustomPreset[] {
  if (!Array.isArray(list)) throw bad("custom: expected a list");
  const names: string[] = [];
  const ids: string[] = [];
  for (const c of list as unknown[]) {
    if (!isObject(c) || typeof c.id !== "string" || !c.id || builtin(c.id) || ids.includes(c.id)) throw bad("custom: every preset needs its own id");
    const problem = typeof c.name === "string" ? nameProblem(c.name, names) : "Give it a name.";
    if (problem) throw bad(problem);
    if (modeOf(c.mode) !== c.mode) throw bad(`mode: use one of ${MODES.join(", ")}`);
    if (!isProtect(c.protect)) throw bad(`protect: use one of ${PROTECT_MODES.join(", ")}`);
    assertOverrides(c.overrides);
    if (c.notes !== undefined && (typeof c.notes !== "string" || c.notes.length > NOTES_MAX)) throw bad(`notes: use at most ${NOTES_MAX} characters`);
    names.push(c.name as string);
    ids.push(c.id);
  }
}

function assertActive(v: unknown): asserts v is ActivePreset | undefined {
  if (v === undefined) return;
  if (!isObject(v) || typeof v.id !== "string" || (v.mode !== undefined && modeOf(v.mode) !== v.mode)) throw bad("active: expected { id, mode }");
}

/** Throws a 400 CliError unless `v` is a valid `policy.presets`. */
export function assertPresets(v: unknown): asserts v is PresetsConfig {
  if (!isObject(v)) throw bad("expected an object");
  assertCustom(v.custom);
  assertActive(v.active);
  if (v.undo === undefined) return;
  if (!isObject(v.undo) || !isProtect(v.undo.protect)) throw bad("undo: expected the previous state");
  assertCustom(v.undo.custom);
  assertActive(v.undo.active);
  assertOverrides(v.undo.overrides);
}
