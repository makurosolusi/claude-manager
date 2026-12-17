import type { Database } from "bun:sqlite";
import { userInfo } from "node:os";
import { cleanLine } from "../nodes/nodes.text.ts";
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

const MAX_PROJECTS = 50;
const MAX_MANAGERS = 50;
const txt = (v: unknown, max: number): string | null => (typeof v === "string" ? cleanLine(v, max) : null);

/**
 * A directory a device sent, checked field by field: only strings of the right kind, every handle on the sending device itself
 * (so a reply can never point an address at another device or at a local manager). Entries that fail are dropped; null when nothing usable.
 */
export function parseDirectory(raw: unknown, fromDevice: string): DirData | null {
  const o = raw as { device?: { id?: unknown; name?: unknown; user?: unknown }; projects?: unknown } | null;
  if (!o || typeof o !== "object" || o.device?.id !== fromDevice || !Array.isArray(o.projects)) return null;
  const projects: DirData["projects"] = [];
  for (const p of o.projects.slice(0, MAX_PROJECTS) as { project?: unknown; managers?: unknown }[]) {
    const project = txt(p?.project, 60);
    if (!project || !Array.isArray(p.managers)) continue;
    const managers: DirManager[] = [];
    for (const m of p.managers.slice(0, MAX_MANAGERS) as Record<string, unknown>[]) {
      const handle = typeof m?.handle === "string" && m.handle.length <= 100 && m.handle.startsWith(`${fromDevice}/`) && !/[\x00-\x1f\x7f]/.test(m.handle) ? m.handle : null;
      const label = txt(m?.label, 80);
      const status = txt(m?.status, 20);
      if (!handle || !label || !status) continue;
      const name = m.name === undefined ? null : txt(m.name, 60);
      const task = m.task === undefined ? null : txt(m.task, 120);
      managers.push({ handle, label, status, ...(name ? { name } : {}), ...(task ? { task } : {}) });
    }
    if (managers.length) projects.push({ project, managers });
  }
  return { device: { id: fromDevice, name: txt(o.device.name, 40) ?? "", user: txt(o.device.user, 40) ?? "" }, projects };
}

const QUOTE_LINES = 40;

/** Remote text with every line quoted ("> ") and brackets turned to parentheses, so it cannot imitate an app marker, an owner tag or a header. */
export const quoted = (text: unknown, max = 1500): string =>
  String(text ?? "").split("\n").slice(0, QUOTE_LINES).map((l) => `> ${cleanLine(l, 300).replace(/\[/g, "(").replace(/\]/g, ")")}`).join("\n").slice(0, max);

/**
 * Who wrote a message, as shown to a manager or the owner: the device's own stored name plus the verified handle's tail, never a
 * name the message carries. Only a person posting on THIS device is shown as the owner; a remote "human" claim is not believed.
 */
export function senderLabel(db: Database, me: string, fromDevice: string, handle: string, human: boolean): string {
  // Brackets and quotes are what a label could use to end itself and start another, so none survive in text a device chose.
  const plain = (s: string, max: number) => cleanLine(s, max).replace(/[[\]()"'`]/g, " ").replace(/\s+/g, " ").trim();
  const tail = plain(handle.slice(handle.indexOf("/") + 1), 40);
  if (fromDevice === me) return human ? "this device's owner" : `local manager ${tail}`;
  const name = listContacts(db).find((c) => c.deviceId === fromDevice)?.name ?? fromDevice.slice(0, 8);
  // Always starts with the fixed words below, which the local-owner label never does, and carries the device tag the name cannot fake.
  return `linked device #${fromDevice.slice(0, 4)} named ${JSON.stringify(plain(name, 40))}, manager ${tail}`;
}

export const cacheDirectory =(db: Database, deviceId: string, dir: DirData): void =>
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
      const dir = parseDirectory(JSON.parse(raw), c.deviceId);
      if (dir) rows.push(...flatten(dir, false).map((e) => ({ ...e, deviceName: c.name })));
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
