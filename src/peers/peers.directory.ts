import type { Database } from "bun:sqlite";
import { userInfo } from "node:os";
import { CliError } from "../cli.error.ts";
import { loadState } from "../host/host.state.ts";
import { backfillLabels, machineName, projectPart } from "../host/manager.label.ts";
import type { ManagerRecord } from "../host/manager.record.ts";
import { formatAddress, labelTail, resolveAddress, uniqueAddress } from "./peers.handle.ts";
import { HUMAN_TAIL, type LocalManager } from "./peers.chat.types.ts";
import { listContacts } from "./peers.contacts.ts";
import type { Candidate, Identity } from "./peers.types.ts";

// The directory: device -> projects -> managers with the title of what each is on. Own managers come from the host's list,
// other devices' from the answer they gave to a directory request (kept in contacts.dir_json). Hidden projects are left out.

/** One manager anywhere: where it lives and how to reach it. */
export interface Entry {
  deviceId: string; deviceName: string; local: boolean; project: string; label: string; handle: string;
  name?: string; status: string; task?: string; address: string;
}
/** A device's directory as it travels: `projects` maps a project to its managers. */
export interface DirData { device: { id: string; name: string; user: string }; projects: { project: string; managers: DirManager[] }[] }
interface DirManager { handle: string; label: string; name?: string; status: string; task?: string }

export const osUser = (): string => {
  try { return userInfo().username; } catch { return process.env.USER ?? ""; } // no passwd entry in a container: only a hint in the card
};
export const humanHandle = (deviceId: string): string => `${deviceId}/${HUMAN_TAIL}`;
export const managerHandle = (deviceId: string, label: string): string => `${deviceId}/${labelTail(label)}`;
export const deviceOfHandle = (handle: string): string => handle.slice(0, handle.indexOf("/"));

/** The host's records as directory managers; a record without a label gets the one the host would give it. */
export function localManagers(records: readonly ManagerRecord[], machine = machineName()): LocalManager[] {
  const list = records.filter((m) => !!m && typeof m.cwd === "string");
  backfillLabels(list as ManagerRecord[], machine);
  return list.map((m) => ({ id: m.id, label: m.label ?? machine, ...(m.name ? { name: m.name } : {}), project: projectPart(m.cwd), status: m.status, ...(m.title ? { task: m.title } : {}) }));
}

/** Managers read from the host's state file (for the CLI and the MCP server, which are not the host). */
export const stateManagers = (): LocalManager[] => localManagers(loadState().managers.map((m) => ({ ...m })));

/** This device's directory for `forRemote` (hidden projects left out) or for itself (everything). */
export function buildDirectory(me: Identity, managers: readonly LocalManager[], forRemote: boolean): DirData {
  const by = new Map<string, DirManager[]>();
  for (const m of managers) {
    if (forRemote && me.hiddenProjects.includes(m.project)) continue;
    const row: DirManager = { handle: managerHandle(me.deviceId, m.label), label: labelTail(m.label), ...(m.name ? { name: m.name } : {}), status: m.status, ...(m.task ? { task: m.task } : {}) };
    by.set(m.project, [...(by.get(m.project) ?? []), row]);
  }
  return { device: { id: me.deviceId, name: me.name, user: osUser() }, projects: [...by].map(([project, ms]) => ({ project, managers: ms })) };
}

export const cacheDirectory = (db: Database, deviceId: string, dir: DirData): void =>
  void db.query("UPDATE contacts SET dir_json = ?, last_seen = ? WHERE device_id = ?").run(JSON.stringify(dir), Date.now(), deviceId);

const flatten = (dir: DirData, local: boolean): Omit<Entry, "address">[] =>
  dir.projects.flatMap((p) => p.managers.map((m) => ({
    deviceId: dir.device.id, deviceName: dir.device.name, local, project: p.project, label: m.label, handle: m.handle, ...(m.name ? { name: m.name } : {}), status: m.status, ...(m.task ? { task: m.task } : {}),
  })));

/** Every manager this device knows: its own and the last directory each linked device gave. Addresses are unique among them. */
export function allEntries(db: Database, me: Identity, managers: readonly LocalManager[]): Entry[] {
  const rows = flatten(buildDirectory(me, managers, false), true);
  for (const c of listContacts(db)) {
    if (c.blocked) continue;
    const raw = (db.query("SELECT dir_json FROM contacts WHERE device_id = ?").get(c.deviceId) as { dir_json: string | null } | null)?.dir_json;
    if (!raw) continue;
    try {
      rows.push(...flatten(JSON.parse(raw) as DirData, false).map((e) => ({ ...e, deviceName: c.name })));
    } catch {
      continue; // a damaged cache is only a stale directory: the next directory answer replaces it
    }
  }
  const cands: Candidate[] = rows.map((r) => ({ deviceId: r.deviceId, deviceName: r.deviceName, label: r.label }));
  return rows.map((r, i) => ({ ...r, address: uniqueAddress(cands[i]!, cands) }));
}

const norm = (s: string): string => s.toLowerCase();

/** The entries whose device, project, label, name, task or address contains `query` (all of them for an empty query). */
export function findEntries(all: readonly Entry[], query: string): Entry[] {
  const q = norm(query.trim());
  if (!q) return [...all];
  return all.filter((e) => [e.deviceName, e.project, e.label, e.name ?? "", e.task ?? "", e.address, e.handle].some((s) => norm(s).includes(q)));
}

/** The one manager `spec` means: a handle, an address ("device:project"), or text that matches exactly one manager. */
export function resolveEntry(all: readonly Entry[], spec: string): Entry {
  const text = spec.trim();
  const byHandle = all.find((e) => e.handle === text);
  if (byHandle) return byHandle;
  const cands: Candidate[] = all.map((e) => ({ deviceId: e.deviceId, deviceName: e.deviceName, label: e.label }));
  const a = resolveAddress(text, cands);
  if (a.ok) return all.find((e) => e.deviceId === a.match.deviceId && e.label === a.match.label)!;
  const hits = a.candidates.length ? a.candidates.map((c) => all.find((e) => e.deviceId === c.deviceId && e.label === c.label)!) : findEntries(all, text);
  const [only] = hits;
  if (only && hits.length === 1) return only;
  const list = hits.slice(0, 5).map((e) => e.address).join(", ");
  throw new CliError(hits.length ? `"${spec}" matches ${hits.length} managers (${list}): use the full address` : `no manager "${spec}" is known (try \`peers find\`)`, 1, hits.length ? "invalid" : "not_found");
}

/** The address a local manager answers to: "device:project[-N]". */
export const addressOf = (me: Identity, m: LocalManager): string => formatAddress(me.name, m.label);
