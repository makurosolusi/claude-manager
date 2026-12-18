import { sendJson } from "./api.write.ts";
import { apiJson } from "./workspace.files.ts";

// The Contacts page's calls. Everything a linked device wrote arrives as plain strings (the server marks it `untrusted`):
// render it as text only, never as HTML.

export const PEERS_PATH = "/api/peers";

/** `call`/`animal`/`callAddress` ("kambing@project.device") are absent on a device that has no call names yet. */
export interface PeerManager { handle: string; address: string; label: string; name: string | null; call?: string | null; animal?: string | null; callAddress?: string | null; status: string; task: string | null }

/** The address to show for a manager: its call address, with the device part left off for managers on this device; else its plain address. */
export function shortCallAddress(m: Pick<PeerManager, "address" | "callAddress">, here: boolean): string {
  if (!m.callAddress) return m.address;
  if (!here) return m.callAddress;
  const dot = m.callAddress.lastIndexOf(".");
  return dot > m.callAddress.indexOf("@") ? m.callAddress.slice(0, dot) : m.callAddress;
}
export interface PeerProject { project: string; managers: PeerManager[] }
export interface PeerContact { deviceId: string; tag: string; name: string; trust: "mine" | "contact"; blocked: boolean; lastSeen: number | null; online: boolean; projects: PeerProject[] }
export interface PeerMe { deviceId: string; tag: string; name: string; hidden: string[]; projects: PeerProject[] }
export interface PeersOverview { me: PeerMe; contacts: PeerContact[] }
export interface PeerThread { id: string; title: string; members: number; paused: boolean }
export interface PeerMessage { id: string; at: number; mine: boolean; text: string; read: boolean; label: string }
export interface PeerThreadView { thread: { id: string; title: string; paused: boolean; members: { handle: string; label: string }[] }; messages: PeerMessage[] }

/** The store has no etag, so If-Match is the wildcard the header check needs (as in nodes.client). */
const post = <T>(verb: string, body: unknown = {}) => sendJson<T>("POST", `${PEERS_PATH}/${verb}`, body, "*");

export const fetchPeers = () => apiJson<PeersOverview>("GET", PEERS_PATH);
export const fetchThreads = () => apiJson<{ threads: PeerThread[] }>("GET", `${PEERS_PATH}/threads`);
export const fetchThread = (id: string) => apiJson<PeerThreadView>("GET", `${PEERS_PATH}/threads/${encodeURIComponent(id)}`);

export const postToThread = (thread: string, text: string) => post<{ id: string; notes: string[] }>("post", { thread, text });
export const openThread = (handle: string, text: string, title: string) => post<{ thread: string; notes: string[] }>("open", { handle, text, title });
export const renameDevice = (name: string) => post<{ name: string }>("name", { name });
export const hideProjects = (projects: string[]) => post<{ hidden: string[] }>("hide", { projects });
export const setBlocked = (device: string, blocked: boolean) => post<unknown>(blocked ? "block" : "unblock", { device });
export const unlinkDevice = (device: string) => post<unknown>("unlink", { device });
export const makeInvite = (mine: boolean) => post<{ link: string; expiresAt: number }>("invite", { mine });
/** The body of a join: `mine: true` only when the owner ticked it, never by default. */
export const joinBody = (link: string, mine: boolean) => (mine ? { link, mine: true } : { link });
export const joinWithLink = (link: string, mine = false) => post<{ contact: { name: string } }>("join", joinBody(link, mine));
export const refreshDirectories = () => post<{ stale: string[] }>("refresh");

/** Why the invite, join, block, unlink and hide buttons are off on a paired phone (shown as their tooltip). */
export const PHONE_MANAGE_HINT = "Inviting and unlinking work on your computer for now.";

/** "online", "seen 5m ago" or "not seen yet". */
export function presenceText(c: Pick<PeerContact, "online" | "lastSeen">, now: number): string {
  if (c.online) return "Online";
  if (c.lastSeen === null) return "Not seen yet";
  const min = Math.max(1, Math.round((now - c.lastSeen) / 60_000));
  return min < 60 ? `Seen ${min}m ago` : min < 1440 ? `Seen ${Math.round(min / 60)}h ago` : `Seen ${Math.round(min / 1440)}d ago`;
}
