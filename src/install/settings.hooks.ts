import { CliError } from "../cli.error.ts";
import { plainGroup, unwrapHook } from "./hook.command.form.ts";
import { getKey, setKey, type Settings } from "./settings.merge.ts";

/** Hook events the policy writes; per https://code.claude.com/docs/en/hooks Stop and UserPromptSubmit ignore matchers. */
export type HookEvent = "PreToolUse" | "PostToolUse" | "Stop" | "SessionStart" | "UserPromptSubmit" | "PreCompact" | "SessionEnd" | "PermissionRequest" | "SubagentStart" | "SubagentStop" | "Notification";

/** One hook group (exec form when `args` is set); `matcher` omitted = fires on every occurrence of the event. */
export interface HookGroup {
  matcher?: string;
  hooks: { type: "command"; command: string; args?: string[]; timeout?: number; async?: boolean; onFailure?: "block" | "continue" }[];
}

/** A hook group placed under an event other than (or besides) the main policy PreToolUse group. */
export interface ExtraHook {
  event: HookEvent;
  group: HookGroup;
}

export type HookRevert = "removed" | "keep-modified" | "missing" | null;

/** Settings path of an event's group list, e.g. "hooks.Stop". */
export const hookPath = (event: HookEvent = "PreToolUse") => `hooks.${event}`;

const isEmpty = (v: unknown) =>
  Array.isArray(v) ? v.length === 0 : !!v && typeof v === "object" && Object.keys(v).length === 0;

/** The array at `path`; created when `create`, CliError when the key holds a non-array. */
export function listAt(obj: Settings, path: string, create: boolean): unknown[] | undefined {
  const value = getKey(obj, path);
  if (Array.isArray(value)) return value;
  if (value !== undefined) throw new CliError(`settings key "${path}" must be an array`);
  if (!create) return undefined;
  setKey(obj, path, []);
  return getKey(obj, path) as unknown[];
}

/** Appends the group unless an identical one exists; true = appended (and so ours). */
export function addHookGroup(obj: Settings, group: HookGroup, event: HookEvent = "PreToolUse"): boolean {
  const groups = listAt(obj, hookPath(event), true)!;
  if (groups.some((g) => Bun.deepEquals(g, group))) return false;
  // The same group in the other command form (written by 2.2.0) is replaced, or every hook would run twice.
  const other = groups.findIndex((g) => Bun.deepEquals(plainGroup(g), plainGroup(group)));
  groups.splice(other < 0 ? groups.length : other, other < 0 ? 0 : 1, structuredClone(group));
  return true;
}

/** True when both run the same program with the same args, whichever form each is written in. */
export function sameCommand(a: HookGroup["hooks"][number] | undefined, b: HookGroup["hooks"][number] | undefined): boolean {
  if (!a || !b) return false;
  const [x, y] = [unwrapHook(a), unwrapHook(b)];
  return x.command === y.command && Bun.deepEquals(x.args, y.args);
}

/** Removes the group only if unchanged; an edited group (same command + args) is kept and reported. */
export function removeHookGroup(obj: Settings, group: unknown, event: HookEvent = "PreToolUse"): Exclude<HookRevert, null> {
  const groups = listAt(obj, hookPath(event), false) ?? [];
  const i = groups.findIndex((g) => Bun.deepEquals(g, group));
  if (i >= 0) {
    groups.splice(i, 1);
    return "removed";
  }
  const ours = (group as HookGroup).hooks?.[0];
  return groups.some((g) => (g as HookGroup)?.hooks?.some?.((h) => sameCommand(h, ours))) ? "keep-modified" : "missing";
}

/** Deletes each path holding an empty list/object; order paths leaf first. */
export function pruneEmpty(obj: Settings, paths: string[]): void {
  for (const path of paths) if (isEmpty(getKey(obj, path))) setKey(obj, path, undefined);
}

/** Leaf-first prune paths for the hook events touched: each `hooks.<event>`, then `hooks`. */
export const hookPrunePaths = (events: HookEvent[]) => [...new Set([hookPath(), ...events.map(hookPath)]), "hooks"];

const sameExtra = (a: { event: HookEvent; group: unknown }, b: { event: HookEvent; group: unknown }) =>
  a.event === b.event && Bun.deepEquals(a.group, b.group);

/** Pure: moves the extra groups from `prior` (ours) to `desired`; never touches any other group. */
export function planExtraHooks(settings: Settings, desired: ExtraHook[], prior: { event: HookEvent; group: unknown }[] = []) {
  const changes: { op: "add" | "remove" | "keep" | "set"; list: string; value: unknown }[] = [];
  const removed: HookEvent[] = [];
  for (const p of prior) {
    if (desired.some((d) => sameExtra(d, p))) continue;
    if (removeHookGroup(settings, p.group, p.event) !== "removed") continue;
    removed.push(p.event);
    changes.push({ op: "remove", list: hookPath(p.event), value: p.group });
  }
  if (removed.length) pruneEmpty(settings, [...new Set(removed.map(hookPath)), "hooks"]);
  const owned: ExtraHook[] = [];
  for (const d of desired) {
    const added = addHookGroup(settings, d.group, d.event);
    const ours = added || prior.some((p) => sameExtra(d, p));
    if (ours) owned.push(structuredClone(d));
    changes.push({ op: added ? "add" : ours ? "set" : "keep", list: hookPath(d.event), value: d.group });
  }
  return { extraHooks: owned, changes };
}

/** Reverts each recorded extra group; returns one result per group, in record order. */
export function revertExtraHooks(settings: Settings, extras: { event: HookEvent; group: unknown }[] = []) {
  return extras.map((x) => ({ event: x.event, result: removeHookGroup(settings, x.group, x.event) }));
}
