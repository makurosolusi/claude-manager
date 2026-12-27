import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { sameFolder } from "../storage/path.same.ts";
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

/**
 * The key to use for `cwd`: that of a record of the same folder spelled in another letter case (the pinned one's first,
 * else the oldest), so one folder stays one project; `projectKeyOf(cwd)` when there is none.
 */
export function keyFor(state: HostState, cwd: string, same = sameFolder): string {
  const key = projectKeyOf(cwd);
  const lower = key.toLowerCase();
  const root = projectRootOf(cwd);
  const alike = state.managers.filter((m) => m.projectKey.toLowerCase() === lower);
  const others = alike.filter((m) => m.projectKey !== key && same(projectRootOf(m.cwd), root));
  if (!others.length) return key;
  const pinned = alike.find((m) => state.pins[m.projectKey] === m.id && (m.projectKey === key || others.includes(m)));
  return (pinned ?? oldest(others)).projectKey;
}

const oldest = (list: ManagerRecord[]): ManagerRecord => list.reduce((a, b) => (b.createdAt < a.createdAt ? b : a));

/**
 * Moves the records of one folder that carry several keys onto one: the key of the pinned chat that heard something
 * last, else the key most records have (on a tie the oldest record's). Losing pins are dropped, their chats stay.
 * Returns how many records changed. Mutates `state`.
 */
export function foldKeys(state: HostState, same = sameFolder): number {
  const alike = Map.groupBy(state.managers, (m) => m.projectKey.toLowerCase());
  let changed = 0;
  for (const list of alike.values()) {
    if (new Set(list.map((m) => m.projectKey)).size < 2) continue; // one spelling: no disk look
    const folders: { root: string; records: ManagerRecord[] }[] = [];
    for (const m of list) {
      const root = projectRootOf(m.cwd);
      const folder = folders.find((f) => same(f.root, root));
      if (folder) folder.records.push(m);
      else folders.push({ root, records: [m] });
    }
    for (const { records } of folders) changed += foldOne(state, records);
  }
  return changed;
}

function foldOne(state: HostState, records: ManagerRecord[]): number {
  const heard = (m: ManagerRecord) => m.lastEventAt ?? "";
  const pinned = records.filter((m) => state.pins[m.projectKey] === m.id).sort((a, b) => heard(b).localeCompare(heard(a)));
  const count = (key: string) => records.filter((m) => m.projectKey === key).length;
  const byUse = [...records].sort((a, b) => count(b.projectKey) - count(a.projectKey) || a.createdAt.localeCompare(b.createdAt));
  const winner = (pinned[0] ?? byUse[0]!).projectKey;
  const losers = records.filter((m) => m.projectKey !== winner);
  for (const m of losers) {
    if (state.pins[m.projectKey] === m.id) delete state.pins[m.projectKey];
    if (m.brainKey.toLowerCase() === m.projectKey.toLowerCase()) m.brainKey = winner;
    m.projectKey = winner;
  }
  return losers.length;
}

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
