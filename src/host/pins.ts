import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { HostState, ManagerRecord } from "./host.types.ts";

// Pinned manager per project (PLAN/10 §7.1): one pin per projectKey, mirrored in `record.pinned`.

/** Nearest ancestor of `cwd` holding `.git`, else `cwd` itself. */
export function projectRootOf(cwd: string): string {
  for (let dir = resolve(cwd); ; dir = dirname(dir)) {
    if (existsSync(join(dir, ".git"))) return dir;
    if (dirname(dir) === dir) return resolve(cwd);
  }
}

/** §7.1 key: the project root with every non-alphanumeric character replaced by `-` (Claude Code's projects dir shape). */
export const projectKeyOf = (cwd: string) => projectRootOf(cwd).replace(/[^a-zA-Z0-9]/g, "-");

/** The pinned record of a project, if it still exists. */
export function pinnedFor(state: HostState, projectKey: string): ManagerRecord | undefined {
  const id = state.pins[projectKey];
  return id ? state.managers.find((m) => m.id === id) : undefined;
}

/** Pins `rec` (moving the project's pin to it) or unpins it. Mutates `state`. */
export function setPin(state: HostState, rec: ManagerRecord, on: boolean): void {
  const current = pinnedFor(state, rec.projectKey);
  if (on) {
    if (current && current !== rec) current.pinned = false;
    state.pins[rec.projectKey] = rec.id;
  } else if (state.pins[rec.projectKey] === rec.id) {
    delete state.pins[rec.projectKey];
  }
  rec.pinned = on;
}

/** Drops pins that point at missing records and re-syncs every `pinned` flag. Mutates `state`. */
export function reconcilePins(state: HostState): void {
  const ids = new Set(state.managers.map((m) => m.id));
  for (const [key, id] of Object.entries(state.pins)) if (!ids.has(id)) delete state.pins[key];
  for (const m of state.managers) m.pinned = state.pins[m.projectKey] === m.id;
}
