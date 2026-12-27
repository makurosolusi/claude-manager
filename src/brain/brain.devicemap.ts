import { loadState } from "../host/host.state.ts";
import type { ManagerRecord } from "../host/manager.record.ts";
import { projectKeyOf } from "../host/pins.ts";
import { isPrivate } from "../projects/projects.private.ts";
import { describeRow, worktreeOf } from "./brain.names.ts";
import { BRAIN_BUDGET } from "./brain.memory.types.ts";
import { listBrains, readBrain } from "./brain.store.ts";

// The device map: one short block telling a manager which other projects exist on this device, and brain_recall's
// view of the same projects. Private, missing-folder and worktree brains and the current project never appear.

export const DEVICE_MAP_HEADER = "Other projects on this device (read-only map; use brain_recall; never act on another project unasked):";
export const NO_GOAL = "no goal noted";
const PURPOSE_CHARS = 70;
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** A project another manager may read: its brain key, readable name, last brain change and the manager that works on it. */
export interface DeviceProject {
  key: string;
  name: string;
  updatedAt: string;
  manager?: { call: string; status: string; aliases?: string[] };
}

/** Most recent manager of each brain key (last event, else created), by `brainKey`. */
function managersByKey(): Map<string, ManagerRecord> {
  const by = new Map<string, ManagerRecord>();
  const at = (m: ManagerRecord) => m.lastEventAt ?? m.createdAt ?? "";
  for (const m of loadState().managers) {
    const cur = by.get(m.brainKey);
    if (m.brainKey && (!cur || at(m) > at(cur))) by.set(m.brainKey, m);
  }
  return by;
}

/** Projects with a brain, newest first, other than the one at `cwd`; no private, missing-folder or worktree brain. Throws when the host state is unreadable. */
export function deviceProjects(cwd: string): DeviceProject[] {
  const own = projectKeyOf(cwd);
  const managers = managersByKey();
  const out: DeviceProject[] = [];
  for (const row of listBrains()) {
    if (row.key === own || worktreeOf(row.key)) continue;
    const d = describeRow(row);
    if (d.missing || !d.path || isPrivate(d.path)) continue;
    const m = managers.get(row.key);
    out.push({ key: row.key, name: d.name ?? row.key, updatedAt: row.updatedAt, ...(m?.callName ? { manager: { call: m.callName, status: m.status, ...(m.aliases?.length ? { aliases: m.aliases } : {}) } } : {}) });
  }
  return out;
}

/** "5m", "3h", "2d": how long ago `iso` was. */
export function ago(iso: string, now = Date.now()): string {
  const ms = Math.max(0, now - Date.parse(iso));
  return ms < HOUR ? `${Math.floor(ms / MIN)}m` : ms < DAY ? `${Math.floor(ms / HOUR)}h` : `${Math.floor(ms / DAY)}d`;
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

function row(p: DeviceProject, now: number): string {
  const goal = oneLine(readBrain(p.key).sections.goal[0]?.text ?? "");
  const purpose = goal ? (goal.length > PURPOSE_CHARS ? `${goal.slice(0, PURPOSE_CHARS - 3)}...` : goal) : NO_GOAL;
  return `- ${p.name} · ${ago(p.updatedAt, now)} ago · ${p.manager ? `${p.manager.call} (${p.manager.status})` : "no manager"} · ${purpose}`;
}

/**
 * The map for the manager at `cwd`, within BRAIN_BUDGET.device, most recent first; "" when there is nothing to show.
 * A failure leaves the map out (one stderr line): it must never cost a session its brain.
 */
export function deviceMapBlock(cwd: string, now = Date.now()): string {
  try {
    const lines: string[] = [];
    let used = DEVICE_MAP_HEADER.length;
    for (const p of deviceProjects(cwd)) {
      const line = row(p, now);
      if (used + 1 + line.length > BRAIN_BUDGET.device) break;
      lines.push(line);
      used += 1 + line.length;
    }
    return lines.length ? [DEVICE_MAP_HEADER, ...lines].join("\n") : "";
  } catch (err) {
    process.stderr.write(`claude-manager: device map left out (${err instanceof Error ? err.message : String(err)})\n`);
    return "";
  }
}
