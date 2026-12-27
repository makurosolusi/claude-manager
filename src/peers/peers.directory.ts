import type { Database } from "bun:sqlite";
import { userInfo } from "node:os";
import { cleanLine } from "../nodes/nodes.text.ts";
import { CliError } from "../cli.error.ts";
import { loadState } from "../host/host.state.ts";
import { backfillLabels, machineName, projectPart } from "../host/manager.label.ts";
import type { ManagerRecord, ManagerStatus } from "../host/manager.record.ts";
import { CALL_NAME_RE } from "../host/manager.animals.ts";
import { isCloseName } from "../host/manager.name.rules.ts";
import { callPart, formatAddress, formatCallAddress, labelTail, parseCallAddress, resolveAddress, uniqueAddress } from "./peers.handle.ts";
import { HUMAN_TAIL, type LocalManager } from "./peers.chat.types.ts";
import { listContacts } from "./peers.contacts.ts";
import { TAG_LEN, type Candidate, type Identity } from "./peers.types.ts";

// The directory: device -> projects -> managers with the title of what each is on. Own managers come from the host's list,
// other devices' from the answer they gave to a directory request (kept in contacts.dir_json). Hidden projects are left out.

/** One manager anywhere: where it lives and how to reach it. */
export interface Entry {
  deviceId: string; deviceName: string; local: boolean; project: string; label: string; handle: string;
  name?: string; call?: string; aliases?: string[]; animal?: string; status: string; task?: string; address: string;
  /** "kambing@project.device", present when the manager has a call name. */
  callAddress?: string;
  /** On a linked device that is not the owner's own: its free text is never put in front of a manager. */
  friend?: true;
}
/** A device's directory as it travels: `projects` maps a project to its managers. */
export interface DirData { device: { id: string; name: string; user: string }; projects: { project: string; managers: DirManager[] }[] }
interface DirManager { handle: string; label: string; name?: string; call?: string; aliases?: string[]; animal?: string; status: string; task?: string }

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
  return list.map((m) => ({ id: m.id, label: m.label ?? machine, ...(m.name ? { name: m.name } : {}), ...(m.callName ? { call: m.callName } : {}), ...(m.aliases?.length ? { aliases: m.aliases } : {}), ...(m.animal ? { animal: m.animal } : {}), project: projectPart(m.cwd), status: m.status, ...(m.title ? { task: m.title } : {}), ...(m.central ? { central: true as const } : {}),
    ...(m.mode === "terminal" || m.unattended || m.status === "exited" ? { shut: true as const } : {}) }));
}

/** Managers read from the host's state file (for the CLI and the MCP server, which are not the host). */
export const stateManagers = (): LocalManager[] => localManagers(loadState().managers.map((m) => ({ ...m })));

/**
 * This device's directory for `forRemote` (hidden projects left out, and any project `shown` refuses: the asking contact's perms)
 * or for itself (everything). `own`: the asker is one of the owner's devices.
 */
export function buildDirectory(me: Identity, managers: readonly LocalManager[], forRemote: boolean, shown: (project: string) => boolean = () => true, own = false): DirData {
  const by = new Map<string, DirManager[]>();
  for (const m of managers) {
    // A friend never sees Central (T-954): he must not be able to name it and get a message turn.
    if (forRemote && !own && m.central) continue;
    if (forRemote && (me.hiddenProjects.includes(m.project) || !shown(m.project))) continue;
    const row: DirManager = { handle: managerHandle(me.deviceId, m.label), label: labelTail(m.label), ...(m.name ? { name: m.name } : {}), ...(m.call ? { call: m.call } : {}), ...(m.aliases?.length ? { aliases: m.aliases } : {}), ...(m.animal ? { animal: m.animal } : {}), status: m.status, ...(m.task ? { task: m.task } : {}) };
    by.set(m.project, [...(by.get(m.project) ?? []), row]);
  }
  return { device: { id: me.deviceId, name: me.name, user: osUser() }, projects: [...by].map(([project, ms]) => ({ project, managers: ms })) };
}

const MAX_PROJECTS = 50;
const MAX_MANAGERS = 50;
const MAX_ALIASES = 5;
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
      const call = typeof m.call === "string" && CALL_NAME_RE.test(m.call) ? m.call : null; // a malformed call is dropped; the manager stays reachable by its address
      const animal = typeof m.animal === "string" && CALL_NAME_RE.test(m.animal) ? m.animal : null;
      const aliases = Array.isArray(m.aliases) ? m.aliases.slice(0, MAX_ALIASES).filter((a): a is string => typeof a === "string" && CALL_NAME_RE.test(a)) : [];
      managers.push({ handle, label, status, ...(name ? { name } : {}), ...(call ? { call } : {}), ...(aliases.length ? { aliases } : {}), ...(animal ? { animal } : {}), ...(task ? { task } : {}) });
    }
    if (managers.length) projects.push({ project, managers });
  }
  return { device: { id: fromDevice, name: txt(o.device.name, 40) ?? "", user: txt(o.device.user, 40) ?? "" }, projects };
}

const QUOTE_LINES = 40;

const quoteLine = (l: string): string => `> ${cleanLine(l, 300).replace(/\[/g, "(").replace(/\]/g, ")")}`;
/** Remote text with every line quoted ("> ") and brackets turned to parentheses, so it cannot imitate an app marker, an owner tag or a header. */
export const quoted = (text: unknown, max = 1500): string =>
  String(text ?? "").split("\n").slice(0, QUOTE_LINES).map(quoteLine).join("\n").slice(0, max);
/** `quoted` with nothing cut: a long line goes on in the next quoted one. For a message a manager is to read or answer (TEXT_MAX bounds it). */
export const quotedWhole = (text: string): string => text.split("\n").flatMap((l) => l.match(/.{1,280}/gsu) ?? [""]).map(quoteLine).join("\n");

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

const storedDirectory = (db: Database, deviceId: string): string | null =>
  (db.query("SELECT dir_json FROM contacts WHERE device_id = ?").get(deviceId) as { dir_json: string | null } | null)?.dir_json ?? null;

/** When the stored list of managers of this device arrived; 0 for one an older version stored, null without a usable one. */
export function directoryAt(db: Database, deviceId: string): number | null {
  try {
    const dir = JSON.parse(storedDirectory(db, deviceId) ?? "null") as { at?: unknown } | null;
    return dir ? (typeof dir.at === "number" ? dir.at : 0) : null;
  } catch {
    return null; // a damaged cache counts as none, so the device is asked again
  }
}

const directoryListeners = new Set<() => void>();
/** Calls `fn` when a device's list of managers arrived and says something new. A listener must not throw. Returns the way to stop listening. */
export function onDirectoryChange(fn: () => void): () => void {
  directoryListeners.add(fn);
  return () => void directoryListeners.delete(fn);
}

export function cacheDirectory(db: Database, deviceId: string, dir: DirData): void {
  const now = Date.now();
  const same = storedDirectory(db, deviceId) === JSON.stringify({ ...dir, at: directoryAt(db, deviceId) });
  db.query("UPDATE contacts SET dir_json = ?, last_seen = ? WHERE device_id = ?").run(JSON.stringify({ ...dir, at: now }), now, deviceId);
  if (!same) for (const fn of [...directoryListeners]) fn();
}

// What peers.directory.sync.ts keeps per device, in `meta`.
export const syncKey = (deviceId: string): string => `dir-sync:${deviceId}`;
const heardKey = (deviceId: string): string => `dir-heard:${deviceId}`;
const askedUsKey = (deviceId: string): string => `dir-asked-us:${deviceId}`;

/** Remembers that a contact wrote here just now (`asked`: a question for our list). It proves the contact accepts this device. */
export function noteHeard(db: Database, deviceId: string, asked: boolean, now = Date.now()): void {
  for (const key of [heardKey(deviceId), ...(asked ? [askedUsKey(deviceId)] : [])]) db.query("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run(key, String(now));
}

/** When this contact last wrote here, and last asked for our list; 0 for never. */
export function heardFrom(db: Database, deviceId: string): { at: number; asked: number } {
  const at = (key: string) => Number((db.query("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | null)?.value ?? 0);
  return { at: at(heardKey(deviceId)), asked: at(askedUsKey(deviceId)) };
}

/** Forgets the above for a device that was unlinked: linked again, it starts anew. */
export const forgetSync = (db: Database, deviceId: string): void =>
  void db.query("DELETE FROM meta WHERE key IN (?, ?, ?)").run(syncKey(deviceId), heardKey(deviceId), askedUsKey(deviceId));

const flatten = (dir: DirData, local: boolean): Omit<Entry, "address">[] =>
  dir.projects.flatMap((p) => p.managers.map((m) => ({
    deviceId: dir.device.id, deviceName: dir.device.name, local, project: p.project, label: m.label, handle: m.handle, ...(m.name ? { name: m.name } : {}), ...(m.call ? { call: m.call } : {}), ...(m.aliases?.length ? { aliases: m.aliases } : {}), ...(m.animal ? { animal: m.animal } : {}), status: m.status, ...(m.task ? { task: m.task } : {}),
  })));

const WORD_MAX = 40;
const STATUSES: readonly string[] = ["starting", "working", "needs_you", "waiting", "suspended", "stuck", "exited"] satisfies ManagerStatus[];
/** A name a friend's device chose, as a manager may read it: letters, digits, space, dash, dot and underscore, cut short, so it is no sentence with a mark, a quote or a line of its own. */
export const plainWord = (s: unknown): string =>
  Array.from(String(s ?? "").normalize("NFC").replace(/[^\p{L}\p{N} ._-]+/gu, " ").replace(/\s+/g, " ").trim()).slice(0, WORD_MAX).join("").trim() || "unnamed";
/** The status when it is a known one, else "unknown". */
export const plainStatus = (s: unknown): string => (typeof s === "string" && STATUSES.includes(s) ? s : "unknown");
/** The free text of a friend's entry reduced before its address is built, so the address a manager sees is also the one that resolves. */
const friendsWords = (e: Pick<Entry, "project" | "label" | "status">): Pick<Entry, "project" | "label" | "status"> =>
  ({ project: plainWord(e.project), label: plainWord(e.label), status: plainStatus(e.status) });

/** Every manager this device knows: its own and the last directory each linked device gave. Addresses are unique among them. */
export function allEntries(db: Database, me: Identity, managers: readonly LocalManager[]): Entry[] {
  const rows = flatten(buildDirectory(me, managers, false), true);
  for (const c of listContacts(db)) {
    if (c.blocked) continue;
    const raw = storedDirectory(db, c.deviceId);
    if (!raw) continue;
    try {
      const dir = parseDirectory(JSON.parse(raw), c.deviceId);
      if (dir) rows.push(...flatten(dir, false).map((e) => ({ ...e, ...(c.trust === "mine" ? {} : { ...friendsWords(e), friend: true as const }), deviceName: c.name })));
    } catch {
      continue; // a damaged cache is only a stale directory: the next directory answer replaces it
    }
  }
  const cands: Candidate[] = rows.map((r) => ({ deviceId: r.deviceId, deviceName: r.deviceName, label: r.label }));
  const parts = deviceParts(me, rows);
  return rows.map((r, i) => ({ ...r, address: uniqueAddress(cands[i]!, cands), ...(r.call ? { callAddress: formatCallAddress(r.call, r.project, parts.get(r.deviceId)!) } : {}) }));
}

/**
 * The device part of each device's call addresses, one per device so a full address means one manager. A name that reads
 * the same as another device's gets the start of its id; this computer keeps its plain name, then the lowest id does.
 */
function deviceParts(me: Identity, rows: readonly Pick<Entry, "deviceId" | "deviceName">[]): Map<string, string> {
  const names = new Map(rows.map((r) => [r.deviceId, r.deviceName]));
  const used = new Set([callPart(me.name)]);
  const parts = new Map([[me.deviceId, me.name]]);
  for (const id of [...names.keys()].filter((id) => id !== me.deviceId).sort()) {
    const name = names.get(id)!;
    let part = callPart(name) || "device";
    for (let n = TAG_LEN; used.has(part) && n <= id.length; n++) part = callPart(`${name}-${id.slice(0, n)}`);
    used.add(part);
    parts.set(id, part);
  }
  return parts;
}

/** The device part the entry's call address was built with. */
const devicePart = (e: Entry): string => (e.callAddress ? e.callAddress.slice(e.callAddress.lastIndexOf(".") + 1) : callPart(e.deviceName));

const norm = (s: string): string => s.normalize("NFC").toLowerCase();

/** The entries whose device, project, label, name, task or address contains `query` (all of them for an empty query). */
export function findEntries(all: readonly Entry[], query: string): Entry[] {
  const q = norm(query.trim());
  if (!q) return [...all];
  return all.filter((e) => [e.deviceName, e.project, e.label, e.name ?? "", e.call ?? "", e.task ?? "", e.address, e.callAddress ?? "", e.handle, ...(e.aliases ?? [])].some((s) => norm(s).includes(q)));
}

const fullName = (e: Entry): string => e.callAddress ?? e.address;

const SUGGESTED = 5;
const HOW = "use the full address; ask the owner which one when his words do not say";
/** Up to 5 managers as "full address (on: task)". */
const listed = (es: readonly Entry[]): string =>
  es.slice(0, SUGGESTED).map((e) => `${fullName(e)}${e.task && !e.friend ? ` (on: ${cleanLine(e.task, 60)})` : ""}`).join(", ");
const severalMatch = (spec: string, es: readonly Entry[]): CliError => new CliError(`"${spec}" matches ${es.length} managers (${listed(es)}): ${HOW}`, 1, "invalid");

/** The managers `text` may have meant: the same or a close call name, then any that holds it. Never picked, only listed. */
function maybeMeant(all: readonly Entry[], text: string): Entry[] {
  if (!text) return [];
  const name = parseCallAddress(text)?.name ?? norm(text);
  const near = all.filter((e) => [e.call, ...(e.aliases ?? [])].some((c) => !!c && (c === name || isCloseName(c, name))));
  return [...new Set([...near, ...findEntries(all, text)])];
}

/**
 * The managers a call address means. Several with one name: only the asker's own project on its own device narrows it.
 * Throws when it is still several (listing their full addresses), returns null when no call name matches.
 */
function byCallAddress(all: readonly Entry[], text: string, fromHandle?: string): Entry | null {
  const c = parseCallAddress(text);
  if (!c) return null;
  const where = (e: Entry) => (!c.project || callPart(e.project) === c.project) && (!c.device || devicePart(e) === c.device);
  // A current call name wins; an alias (the name before it changed) only answers when no manager has that call name now.
  const current = all.filter((e) => e.call === c.name && where(e));
  const former = all.filter((e) => e.aliases?.includes(c.name) && where(e));
  const hits = current.length ? current : former;
  // A name a friend's device chose never takes over what already reaches a manager of the owner's by a weaker match.
  if (current.length && current.every((e) => e.friend)) {
    const q = norm(text.trim());
    const bare = !c.project && !c.device;
    const own = all.filter((e) => !e.friend && !current.includes(e) && (former.includes(e) || (bare && [e.project, e.label, e.name ?? ""].some((s) => norm(s) === q))));
    if (own.length) throw severalMatch(text, [...current, ...own]);
  }
  if (hits.length <= 1) return hits[0] ?? null;
  const me = fromHandle ? all.find((e) => e.handle === fromHandle) : undefined;
  const own = me ? hits.filter((e) => e.deviceId === me.deviceId && e.project === me.project) : [];
  if (own.length === 1) return own[0]!;
  throw severalMatch(text, hits);
}

/**
 * The one manager `spec` names exactly: a handle, a call address ("kambing", "kambing@project"), an old address
 * ("device:project"), or the whole project, label or given name when only one manager has it. `fromHandle` is who asks.
 */
export function resolveEntry(all: readonly Entry[], spec: string, fromHandle?: string): Entry {
  const text = spec.trim();
  const byHandle = all.find((e) => e.handle === text);
  if (byHandle) return byHandle;
  const byCall = byCallAddress(all, text, fromHandle);
  if (byCall) return byCall;
  const cands: Candidate[] = all.map((e) => ({ deviceId: e.deviceId, deviceName: e.deviceName, label: e.label }));
  const a = resolveAddress(text, cands);
  if (a.ok) return all.find((e) => e.deviceId === a.match.deviceId && e.label === a.match.label)!;
  const q = norm(text);
  const hits = a.candidates.length
    ? a.candidates.map((c) => all.find((e) => e.deviceId === c.deviceId && e.label === c.label)!)
    : all.filter((e) => !!q && [e.project, e.label, e.name ?? ""].some((s) => norm(s) === q));
  const [only] = hits;
  if (only && hits.length === 1) return only;
  if (hits.length) throw severalMatch(spec, hits);
  const near = maybeMeant(all, text);
  throw new CliError(`no manager "${spec}" is known here (a linked device that is offline shows its managers when it is back)${near.length ? `. Maybe: ${listed(near)}; ${HOW}` : ""}`, 1, "not_found");
}

/** The address a local manager answers to: "device:project[-N]". */
export const addressOf = (me: Identity, m: LocalManager): string => formatAddress(me.name, m.label);
