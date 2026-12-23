// Mentioning a manager in the chat: who can be named, the text a pick inserts, and the `@` the message box reacts to.
// A mention is only words in the owner's message; names come from other devices, so they are plain text everywhere.

import { useEffect, useState } from "react";
import { listManagers } from "./managers.client.ts";
import { fetchPeers, managerName, unlistedLine, type PeerManager, type PeerProject, type PeersOverview } from "./peers.client.ts";
import { onPeerDirectory } from "./use.managers.ts";

/** Most managers the `@` menu lists. */
export const AT_MAX = 8;
/** How long the list of managers is kept before it is read again. */
const PEERS_CACHE_MS = 30_000;

/** The text a mention puts in the box: the call address, which names one manager; without one, name and project as words. */
export const mentionInsert = (m: Pick<PeerManager, "call" | "name" | "label" | "callAddress">, project: string): string =>
  (m.callAddress ? `@${m.callAddress} ` : `${managerName(m)} (${project}) `);

/** `waiting`: this stands for a whole device whose managers are not known yet, and says why; picking it writes the device's name. */
export interface ManagerChoice { handle: string; name: string; animal: string | null; project: string; device: string; insert: string; waiting?: string }

/**
 * Running managers of accepted contacts, then the contacts whose managers are not known yet, then managers of this computer's projects
 * other than the chat's own (`ownLabel`: its host label).
 */
export function managerChoices(o: PeersOverview, ownLabel?: string): ManagerChoice[] {
  const own = (label: string) => ownLabel === label || !!ownLabel?.endsWith(` · ${label}`);
  const of = (device: string, projects: readonly PeerProject[]): ManagerChoice[] => projects.flatMap(({ project, managers }) => managers.filter((m) => m.status !== "exited")
    .map((m) => ({ handle: m.handle, name: managerName(m), animal: m.animal ?? null, project, device, insert: mentionInsert(m, project) })));
  const waiting = o.contacts.flatMap((c): ManagerChoice[] => {
    const line = unlistedLine(c);
    return line ? [{ handle: c.deviceId, name: c.name, animal: null, project: "", device: c.name, insert: `${c.name} `, waiting: line }] : [];
  });
  return [
    ...o.contacts.filter((c) => !c.blocked && c.state !== "pending").flatMap((c) => of(c.name, c.projects)),
    ...waiting,
    ...of(o.me.name, o.me.projects.filter((p) => !p.managers.some((m) => own(m.label)))),
  ];
}

/** What is typed after an `@` that ends the box and starts a word; null otherwise (an e-mail address, a word, a file path). */
export const atQuery = (text: string): string | null => /(?:^|\s)@([\p{L}\p{N}._-]*)$/u.exec(text)?.[1] ?? null;

export function filterChoices(all: readonly ManagerChoice[], query: string): ManagerChoice[] {
  const q = query.toLowerCase();
  return all.filter((c) => [c.name, c.project, c.device].some((s) => s.toLowerCase().includes(q))).slice(0, AT_MAX);
}

/** The box's text after a pick: the trailing `@…` word is replaced. */
export const withChoice = (text: string, c: Pick<ManagerChoice, "insert">): string => text.replace(/@[\p{L}\p{N}._-]*$/u, () => c.insert);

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

export function loadPeers():Promise<PeersOverview> {
  if (!cache || Date.now() - cache.at >= PEERS_CACHE_MS) {
    const peers = fetchPeers();
    cache = { at: Date.now(), peers };
    peers.catch(() => { cache = null; });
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

/** The linked devices and this one, read once `wanted` turns true (shared, kept 30 s) and again when a device's managers arrive; null until then or when refused. */
export function useMentionPeers(wanted: boolean): PeersOverview | null {
  const [peers, setPeers] = useState<PeersOverview | null>(null);
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    const read = () => void loadPeers().then((o) => { if (live) setPeers(o); }, warn("the linked devices"));
    read();
    const off = onPeerDirectory((id) => { peersChanged(id); read(); });
    return () => { live = false; off(); };
  }, [wanted]);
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
