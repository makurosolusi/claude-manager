// Mentioning a manager in the chat: who can be named, the text a pick inserts, and the `@` the message box reacts to.
// A mention is only words in the owner's message; names come from other devices, so they are plain text everywhere.

import { useEffect, useState } from "react";
import { shown } from "./inbox.thread.view.ts";
import { listManagers } from "./managers.client.ts";
import { fetchPeers, managerName, presenceText, unlistedLine,type PeerContact, type PeerManager, type PeerProject, type PeersOverview } from "./peers.client.ts";
import { onPeerDirectory } from "./use.managers.ts";
import { NO_FILES, type FileRows } from "./workspace.mention.files.ts";
import { words } from "../../lang/lang.ts";

/** How long the list of managers is kept before it is read again. */
const PEERS_CACHE_MS = 30_000;

/** The text a mention puts in the box: the call address, which names one manager; without one, name and project as words. */
export const mentionInsert = (m: Pick<PeerManager, "call" | "name" | "label" | "callAddress">, project: string): string =>
  (m.callAddress ? `@${m.callAddress} ` : `${managerName(m)} (${project}) `);

/** A person's or own device as its section header shows it; `face` is the name its face is drawn from. This computer has no `trust` or `presence`. */
export interface DeviceHead { key: string; device: string; face: string; trust: string | null; presence: string | null; online: boolean }

/** `waiting`: this stands for a whole device whose managers are not known yet, and says why; it is never picked. */
export interface ManagerChoice {
  handle: string; name: string; animal: string | null; project: string; device: string; insert: string; waiting?: string;
  task: string | null; status: string; head: DeviceHead;
}
/** The rows of one project on one device; `more` counts the ones left out until a name is typed. */
export interface ProjectRows { project: string; items: ManagerChoice[]; more: number }
export interface DeviceSection extends DeviceHead { waiting: string | null; projects: ProjectRows[] }

/** Rows a project shows before a query is typed. */
export const GROUP_MAX = 5;
const SAY = words(
  {
    thisComputer: "This computer", notAnswered: "has not answered yet", mine: "Your device", friend: "Friend",
    noManagers: "Couldn't read the managers.", noFiles: "Couldn't search the project's files.", searching: "Searching…",
    typeName: "Type part of a name to find a file too", nothing: "Nothing by that name", noneYet: "No managers to mention yet",
  },
  {
    thisComputer: "Komputer ini", notAnswered: "belum menjawab", mine: "Perangkat Anda", friend: "Teman",
    noManagers: "Daftar manager tidak terbaca.", noFiles: "Tidak bisa mencari file proyek.", searching: "Mencari…",
    typeName: "Ketik sebagian nama untuk mencari file juga", nothing: "Tidak ada dengan nama itu", noneYet: "Belum ada manager untuk disebut",
  },
);
const waitingFor = (c: PeerContact): string | null => (c.heard === false && !c.blocked && c.state !== "pending" ? SAY().notAnswered : unlistedLine(c));

const working = (m: Pick<PeerManager, "status">): number => (m.status === "working" ? 0 : 1);

/**
 * Running managers of accepted contacts and of this computer's projects other than the chat's own (`ownLabel`: its host label), in the order
 * the menu draws them. Devices: another one that has the chat's project (by name), then online ones (this computer first), then the rest.
 * In a device: the chat's project, then projects with a working manager. In a project: working managers first.
 */
export function managerChoices(o: PeersOverview, ownLabel?: string, now = Date.now()): ManagerChoice[] {
  const own = (label: string) => ownLabel === label || !!ownLabel?.endsWith(` · ${label}`);
  const mine = (p: PeerProject) => p.managers.some((m) => own(m.label));
  const chatProject = o.me.projects.find(mine)?.project;
  const running = (projects: readonly PeerProject[]) => projects
    .map((p) => ({ project: p.project, managers: p.managers.filter((m) => m.status !== "exited").sort((a, b) => working(a) - working(b)) }))
    .filter((p) => p.managers.length > 0)
    .sort((a, b) => projectRank(a) - projectRank(b));
  const projectRank = (p: PeerProject) => (p.project === chatProject ? 0 : p.managers.some((m) => m.status === "working") ? 1 : 2);
  const me: DeviceHead = { key: o.me.deviceId, device: SAY().thisComputer, face: shown(o.me.name), trust: null, presence: null, online: true };
  const devices = [
    { head: me, projects: running(o.me.projects.filter((p) => !mine(p))), why: null, rank: 1 },
    ...o.contacts.filter((c) => !c.blocked && c.state !== "pending").map((c) => {
      const head: DeviceHead = { key: c.deviceId, device: shown(c.name), face: shown(c.name), trust: c.trust === "mine" ? SAY().mine : SAY().friend, presence: presenceText(c, now), online: c.online };
      const projects = running(c.projects);
      return { head, projects, why: waitingFor(c), rank: projects.some((p) => p.project === chatProject) ? 0 : c.online ? 1 : 2 };
    }),
  ].sort((a, b) => a.rank - b.rank);
  return devices.flatMap(({ head, projects, why }): ManagerChoice[] => [
    ...(why ? [{ handle: head.key, name: head.device, animal: null, project: "", device: head.device, insert: "", waiting: why, task: null, status: "", head }] : []),
    ...projects.flatMap(({ project, managers }) => managers.map((m) => ({
      handle: m.handle, name: shown(managerName(m)), animal: m.animal ?? null, project: shown(project), device: head.device, insert: mentionInsert(m, project),
      task: m.task ? shown(m.task) : null, status: m.status, head,
    }))),
  ]);
}

/** What is typed after an `@` that ends the box and starts a word, a file path too; null otherwise (an e-mail address, a full call address, a word). */
export const atQuery = (text: string): string | null => /(?:^|\s)@([^\s@"]*)$/.exec(text)?.[1] ?? null;

export function filterChoices(all: readonly ManagerChoice[], query: string): ManagerChoice[] {
  const q = query.toLowerCase();
  return all.filter((c) => [c.name, c.project, c.device, c.task ?? ""].some((s) => s.toLowerCase().includes(q)));
}

/** Choices by device, then by project, keeping the order they come in; a project shows at most `max` rows. */
export function sections(all: readonly ManagerChoice[], max: number): DeviceSection[] {
  const devices = new Map<string, DeviceSection>();
  for (const c of all) {
    const section = devices.get(c.head.key) ?? { ...c.head, waiting: null, projects: [] };
    devices.set(c.head.key, section);
    if (c.waiting) { section.waiting = `${c.waiting.charAt(0).toUpperCase()}${c.waiting.slice(1)}`; continue; }
    let rows = section.projects.find((p) => p.project === c.project);
    if (!rows) section.projects.push(rows = { project: c.project, items: [], more: 0 });
    if (rows.items.length < max) rows.items.push(c);
    else rows.more++;
  }
  return [...devices.values()];
}

/** The lines under the rows: what could not be read or is on its way, and an answer when there is no row. */
function atLines(peers: "ok" | "wait" | "failed", groups: number, query: string, files: FileRows): string[] {
  const t = SAY();
  const lines = [...(peers === "failed" ? [t.noManagers] : []), ...(files.failed ? [t.noFiles] : [])];
  if (peers === "wait" || (files.busy && !files.items.length)) lines.push(t.searching);
  else if (!query && files.offered) lines.push(t.typeName);
  else if (!lines.length && !groups && !files.items.length) lines.push(query ? t.nothing : t.noneYet);
  return lines;
}

/** What the `@` menu shows: device sections, the managers to pick (`items`: in drawn order), and lines that only say something. Never all empty. */
export function atMenu(o: PeersOverview | null, ownLabel: string | undefined, query: string, now = Date.now(), files = NO_FILES, failed = false): { groups: DeviceSection[]; items: ManagerChoice[]; lines: string[] } {
  const groups = o ? sections(filterChoices(managerChoices(o, ownLabel, now), query), query ? Infinity : GROUP_MAX) : [];
  const items = groups.flatMap((g) => g.projects.flatMap((p) => p.items));
  return { groups, items, lines: atLines(failed ? "failed" : o ? "ok" : "wait", groups.length, query, files) };
}

/** The box's text after a pick: the trailing `@…` word is replaced. */
export const withChoice = (text: string, c: Pick<ManagerChoice, "insert">): string => text.replace(/@[^\s@"]*$/, () => c.insert);

/** Who a full address in a sent message means, or null when no manager known here has it. */
export function managerAt(o: PeersOverview, address: string): { name: string; project: string; device: string } | null {
  const wanted = address.toLowerCase();
  const places = [...o.contacts.map((c) => ({ device: c.name, projects: c.projects })), { device: o.me.name, projects: o.me.projects }];
  for (const { device, projects } of places)
    for (const p of projects) {
      const m = p.managers.find((x) => x.callAddress?.toLowerCase() === wanted);
      if (m) return { name: managerName(m), project: p.project, device };
    }
  return null;
}

let cache: { at: number; peers: Promise<PeersOverview> } | null = null;

export function loadPeers(fresh = false): Promise<PeersOverview> {
  if (fresh || !cache || Date.now() - cache.at >= PEERS_CACHE_MS) {
    const peers = fetchPeers();
    cache = { at: Date.now(), peers };
    peers.catch(() => { if (cache?.peers === peers) cache = null; });
  }
  return cache.peers;
}

const warn = (what: string) => (e: unknown): null => {
  console.warn(`manager mentions: cannot read ${what}: ${e instanceof Error ? e.message : String(e)}`);
  return null;
};

let lastChange = "";
/** After a device's list of managers changed (`id`, one per change): drops the kept answer once, however many places listen. */
export function peersChanged(id: string): void {
  if (id !== lastChange) cache = null;
  lastChange = id;
}

/**
 * The linked devices and this one, read once `wanted` turns true (shared, kept 30 s; `fresh`: read again every time it does) and again
 * when a device's managers arrive. The last answer stays while a new one is on its way; null before the first one. `onFailed`: told
 * after every read whether it failed.
 */
export function useMentionPeers(wanted: boolean, fresh = false, onFailed?: (failed: boolean) => void): PeersOverview | null {
  const [peers, setPeers] = useState<PeersOverview | null>(null);
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    const read = (again = false) => void loadPeers(again).then((o) => { if (live) { setPeers(o); onFailed?.(false); } }, (e: unknown) => { warn("the linked devices")(e); if (live) onFailed?.(true); });
    read(fresh);
    const off = onPeerDirectory((id) => { peersChanged(id); read(); });
    return () => { live = false; off(); };
  }, [wanted, fresh]);
  return peers;
}

/** The host label of the chat's manager, so its own project is left out of the menu. */
export function useOwnLabel(wanted: boolean, managerId?: string): string | undefined {
  const [label, setLabel] = useState<string>();
  useEffect(() => {
    if (!wanted || !managerId) return;
    let live = true;
    void listManagers().then((l) => { if (live) setLabel(l.managers.find((m) => m.id === managerId)?.label); }, warn("this chat's manager"));
    return () => { live = false; };
  }, [wanted, managerId]);
  return label;
}
