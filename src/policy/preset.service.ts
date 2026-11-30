import { CliError } from "../cli.error.ts";
import type { Config } from "../config/config.store.ts";
import { conflict, requirePolicy } from "./policy.service.ts";
import { assertCells, isProtect, PROTECT_MODES } from "./policy.presets.ts";
import { assertRow } from "./policy.effective.ts";
import type { CustomPreset, PermissionMode, PolicyConfig, PresetDef, PresetsConfig, PresetsUndo } from "./policy.types.ts";
import { assertPresets } from "./preset.check.ts";
import { AUTO_ID, BUILTINS, builtin, builtinDef, modeOf, MODES, nameProblem, NOTES_MAX, SKIP_RISK } from "./preset.builtin.ts";

// Preset changes as pure config transforms; `applyPolicy` writes them. Each keeps the state before it, for Undo.

/** What a change must know about this machine: the mode in the user settings, and what a wanted mode becomes (Auto → Manual when it can't be used). */
export interface PresetEnv { userMode: PermissionMode | undefined; blocked: Partial<Record<PermissionMode, string>>; resolve: (mode: PermissionMode) => PermissionMode }
/** Fields of a custom preset as the page and the CLI send them. */
export type PresetInput = Partial<Pick<CustomPreset, "name" | "mode" | "protect" | "overrides" | "notes">>;

/** The policy; 409 without one, or when it lives in one project (the mode is a user setting). */
function userPolicy(config: Config): PolicyConfig {
  const p = requirePolicy(config);
  if (p.scope !== "user") conflict('Presets set your user settings, but claude-manager is installed in one project only. Run "claude-manager install" to install it for your user.');
  return p;
}
const presetsOf = (p: PolicyConfig): PresetsConfig => p.presets ?? { custom: [] };
const sliceOf = (p: PolicyConfig): PresetsUndo => ({ ...(presetsOf(p).active ? { active: presetsOf(p).active } : {}), custom: presetsOf(p).custom, protect: p.protect, overrides: p.overrides });
const same = (a: Pick<PresetDef, "protect" | "overrides">, b: Pick<PresetDef, "protect" | "overrides">) => a.protect === b.protect && Bun.deepEquals(a.overrides, b.overrides);

/** Stores `next`, keeping the state of `before` for Undo. */
function commit(config: Config, before: PolicyConfig, next: Partial<PresetsUndo>): Config {
  const was = sliceOf(before);
  const { active, custom, protect, overrides } = { ...was, ...next };
  const presets: PresetsConfig = { ...(active ? { active } : {}), custom, undo: was };
  assertPresets(presets);
  return { ...config, policy: structuredClone({ ...before, enabled: true, protect, overrides, presets }) };
}

/** A preset by id or name (case ignored); 404 when there is none. */
export function findPreset(config: Config, key: string): { id: string; name: string; def: PresetDef; custom?: CustomPreset } {
  const is = (x: { id: string; name: string }) => x.id === key || x.name.toLowerCase() === key.toLowerCase();
  const b = BUILTINS.find(is);
  if (b) return { id: b.id, name: b.name, def: builtinDef(b) };
  const c = presetsOf(config.policy ?? ({} as PolicyConfig)).custom.find(is);
  if (!c) throw new CliError(`no preset "${key}". See them: claude-manager preset list`, 1, "not_found");
  return { id: c.id, name: c.name, def: { mode: c.mode, protect: c.protect, overrides: c.overrides }, custom: c };
}

/** The preset that matches what is in effect now; null = the owner's own settings. `autoBuiltin`: an unset mode means Auto. */
export function activePreset(config: Config, userMode: PermissionMode | undefined, autoBuiltin = true): string | null {
  const p = config.policy?.enabled ? config.policy : undefined;
  const active = p?.presets?.active;
  if (active && active.mode === userMode) {
    if (p!.presets!.custom.some((c) => c.id === active.id)) return active.id;
    // Auto written as Manual (not available here) is still the Auto preset.
    if (builtin(active.id) && same(p!, { protect: "off", overrides: {} })) return active.id;
  }
  if (p && !same(p, { protect: "off", overrides: {} })) return null;
  const mode = userMode ?? (autoBuiltin ? "auto" : "default");
  return BUILTINS.find((b) => b.mode === mode)?.id ?? null;
}

const uniqueName = (base: string, custom: readonly CustomPreset[]): string => {
  for (let i = 1; ; i++) {
    const name = i === 1 ? base : `${base} ${i}`;
    if (!nameProblem(name, custom.map((c) => c.name))) return name;
  }
};
const newId = () => `c-${crypto.randomUUID().slice(0, 8)}`;

/** The custom list with the owner's unsaved protection and cells kept as a preset, when switching would drop them. */
function keepUnsaved(config: Config, p: PolicyConfig, next: PresetDef, env: PresetEnv): CustomPreset[] {
  const { active, custom } = presetsOf(p);
  const saved = custom.some((c) => c.id === active?.id || same(c, p));
  if (!p.enabled || saved || same(p, next) || same(p, { protect: "off", overrides: {} })) return custom;
  return [...custom, { id: newId(), name: uniqueName("My settings", custom), mode: env.userMode ?? "auto", protect: p.protect, overrides: p.overrides, notes: "Kept when you switched to another preset." }];
}

function checkMode(mode: PermissionMode, env: PresetEnv, confirm: boolean): void {
  if (env.blocked[mode]) conflict(env.blocked[mode]!);
  if (mode === "bypassPermissions" && env.userMode !== mode && !confirm) conflict(`Not changed. ${SKIP_RISK} Confirm to use it (claude-manager: --confirm true).`);
}

/** Makes `key` the active preset. */
export function usePreset(config: Config, key: string, env: PresetEnv, confirm = false): Config {
  const p = userPolicy(config);
  const { id, def } = findPreset(config, key);
  checkMode(def.mode, env, confirm);
  return commit(config, p, { active: { id, mode: env.resolve(def.mode) }, custom: keepUnsaved(config, p, def, env), protect: def.protect, overrides: def.overrides });
}

/** Checks the given fields; every row must exist unless `stored` already held it unchanged. */
function checkInput(config: Config, input: PresetInput, skipped: readonly string[], stored: PolicyConfig["overrides"], others: string[]): PresetInput {
  const fail = (field: string, why: string) => new CliError(`${field}: ${why}`);
  const known = ["name", "mode", "protect", "overrides", "notes"];
  const extra = Object.keys(input).find((k) => !known.includes(k));
  if (extra) throw new CliError(`unknown field "${extra}"`);
  if (input.name !== undefined) {
    const problem = typeof input.name === "string" ? nameProblem(input.name, others) : "Give it a name.";
    if (problem) throw fail("name", problem);
  }
  if (input.mode !== undefined && !modeOf(input.mode)) throw fail("mode", `use one of ${MODES.join(", ")}`);
  if (input.protect !== undefined && !isProtect(input.protect)) throw fail("protect", `use one of ${PROTECT_MODES.join(", ")}`);
  if (input.notes !== undefined && (typeof input.notes !== "string" || input.notes.length > NOTES_MAX)) throw fail("notes", `use at most ${NOTES_MAX} characters`);
  if (input.overrides !== undefined) {
    if (!input.overrides || typeof input.overrides !== "object" || Array.isArray(input.overrides)) throw fail("overrides", "expected an object");
    for (const [row, cells] of Object.entries(input.overrides)) {
      assertCells(cells, row);
      if (!(Object.hasOwn(stored, row) && Bun.deepEquals(stored[row], cells))) assertRow(config, row, skipped);
    }
  }
  return { ...input, ...(input.name === undefined ? {} : { name: input.name.trim() }), ...(input.mode === undefined ? {} : { mode: modeOf(input.mode)! }) };
}

/** Adds a custom preset: `from` (default: what is in effect now) with `input` on top. `use` also makes it active. */
export function createPreset(config: Config, input: PresetInput, env: PresetEnv, o: { from?: string; use?: boolean; confirm?: boolean; skipped?: readonly string[] } = {}): Config {
  const p = userPolicy(config);
  const { custom } = presetsOf(p);
  const base: PresetDef = o.from ? findPreset(config, o.from).def : { mode: env.userMode ?? "auto", protect: p.protect, overrides: p.overrides };
  const { name, notes, ...rest } = checkInput(config, { ...input, name: input.name ?? "" }, o.skipped ?? [], base.overrides, custom.map((c) => c.name));
  const made: CustomPreset = { id: newId(), name: name!, ...base, ...rest, ...(notes ? { notes } : {}) };
  if (o.use) checkMode(made.mode, env, o.confirm ?? false);
  const list = [...(o.use ? keepUnsaved(config, p, made, env) : custom), made];
  return commit(config, p, { custom: list, ...(o.use ? { active: { id: made.id, mode: env.resolve(made.mode) }, protect: made.protect, overrides: made.overrides } : {}) });
}

const ownPreset = (config: Config, key: string): CustomPreset =>
  findPreset(config, key).custom ?? conflict("The ready presets can't be changed. Duplicate it, then edit the copy.");

/** Changes a custom preset; the active one is applied at once. */
export function editPreset(config: Config, key: string, input: PresetInput, env: PresetEnv, o: { confirm?: boolean; skipped?: readonly string[] } = {}): Config {
  const p = userPolicy(config);
  const old = ownPreset(config, key);
  const { active, custom } = presetsOf(p);
  const change = checkInput(config, input, o.skipped ?? [], old.overrides, custom.filter((c) => c !== old).map((c) => c.name));
  if (!Object.keys(change).length) throw new CliError("nothing to change: give a name, mode, protect, cells or notes");
  const next: CustomPreset = { ...old, ...change };
  if (!next.notes) delete next.notes;
  const isActive = active?.id === old.id;
  if (isActive && next.mode !== old.mode) checkMode(next.mode, env, o.confirm ?? false);
  const list = custom.map((c) => (c === old ? next : c));
  return commit(config, p, { custom: list, ...(isActive ? { active: { id: old.id, mode: next.mode === old.mode ? active!.mode : env.resolve(next.mode) }, protect: next.protect, overrides: next.overrides } : {}) });
}

/** Removes a custom preset; deleting the active one switches to Auto. */
export function deletePreset(config: Config, key: string, env: PresetEnv): Config {
  const p = userPolicy(config);
  const old = ownPreset(config, key);
  const { active, custom } = presetsOf(p);
  const list = custom.filter((c) => c !== old);
  if (active?.id !== old.id) return commit(config, p, { custom: list });
  return commit(config, p, { custom: list, active: { id: AUTO_ID, mode: env.resolve("auto") }, protect: "off", overrides: {} });
}

/** Puts back the state before the last preset change; 409 when there is none. */
export function undoPresets(config: Config, env: PresetEnv): Config {
  const p = userPolicy(config);
  const undo = presetsOf(p).undo ?? conflict("Nothing to undo.");
  const { protect, overrides, ...presets } = undo;
  const mode = presets.active?.mode;
  if (mode && mode !== env.userMode && env.blocked[mode]) conflict(env.blocked[mode]!);
  return { ...config, policy: structuredClone({ ...p, protect, overrides, presets }) };
}

/** After any policy write: the active custom preset follows the protection and cells, and a change elsewhere ends the pending Undo. */
export function syncPresets(next: Config, before: Config): Config {
  const p = next.policy;
  if (!p?.presets) return next;
  const { active, custom, undo } = p.presets;
  const list = custom.map((c) => (c.id === active?.id && !same(c, p) ? { ...c, protect: p.protect, overrides: p.overrides } : c));
  const stale = undo && Bun.deepEquals(undo, before.policy?.presets?.undo) && before.policy && !same(p, before.policy);
  if (!stale && list.every((c, i) => c === custom[i])) return next;
  const { undo: _old, ...rest } = p.presets;
  return { ...next, policy: structuredClone({ ...p, presets: { ...rest, custom: list, ...(undo && !stale ? { undo } : {}) } }) };
}
