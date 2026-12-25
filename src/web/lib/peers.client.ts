import { ApiWriteError, sendJson } from "./api.write.ts";
import { CENTRAL_NAME } from "./central.ts";
import { COULDNT } from "./error.copy.ts";
import { fmtInt } from "./format.ts";
import { words } from "../../lang/lang.ts";
import type { DeskState, MessageReview } from "./messages.client.ts";
import { apiJson } from "./workspace.files.ts";

// The calls about linked devices and conversations. Everything a linked device wrote arrives as plain strings (the server marks it `untrusted`):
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
/** What a contact may do here, after the trust level's defaults: `projects` null means every project that is not hidden. */
export interface PeerPerms { directory: boolean; call: boolean; projects: string[] | null; deny?: string[] }
export interface PeerContact {
  deviceId: string; tag: string; name: string; trust: "mine" | "contact"; blocked: boolean; lastSeen: number | null; online: boolean; projects: PeerProject[];
  /** "pending": a friend who joined and waits for the owner's Accept. */ state: "active" | "pending";
  perms: PeerPerms;
  /** Their messages go straight to the manager (the effective value); absent on an older server. */ direct?: boolean;
  /** The own device that introduced this one, if any. */ via: string | null;
  /** False until it has given its list of managers (which may be empty); absent on an older server. */ listed?: boolean;
  /** When the owner's mute ends (ms); absent or null: not muted. */ mutedUntil?: number | null;
  /** False until the first message from it, so what is written waits here; absent on an older server. */ heard?: boolean;
}
export interface PeerMe { deviceId: string; tag: string; name: string; hidden: string[]; projects: PeerProject[] }
/** An open invite; `auto` ones were made by this device itself to link two own devices. */
export interface PeerInvite { id: string; trust: "mine" | "contact"; expiresAt: number; auto: boolean }
/** A node (added over ssh) whose automatic link has not worked yet: why, and when it is tried again. */
export interface PeerLinking { node: string; at: number; reason: string | null; retryAt: number | null }
export interface PeersOverview { me: PeerMe; contacts: PeerContact[]; invites: PeerInvite[]; linking: PeerLinking[] }
/** Someone as the owner reads it ("Peacock" on "office-nabila"); "You" is the owner on this device. Text from other devices: plain only. */
export interface PeerPerson { name: string; animal: string | null; device: string; project: string | null }
/** "friend": another person's device is in it; "mine": only the owner's own devices; "local": this device alone. */
export type ThreadKind = "friend" | "mine" | "local";
export interface PeerLast { text: string; who: PeerPerson; mine: boolean; auto: boolean }
export interface PeerThread {
  id: string; title: string; members: number; paused: boolean; unread: number; mutedUntil?: number | null; /** Newest message (ms); null with none. */ lastAt?: number | null;
  kind?: ThreadKind; people?: PeerPerson[]; last?: PeerLast | null;
  /** How many messages wait for the owner's yes or one tap. */ waiting?: number; desk?: DeskState | null;
}
export interface PeerMessage { id: string; at: number; mine: boolean; text: string; read: boolean; label: string; who?: PeerPerson; auto?: boolean; review?: MessageReview | null; desk?: DeskState | null; /** Written to Central, which reads messages and does not answer them. */ reads?: true }
export interface PeerThreadView { thread: { id: string; title: string; paused: boolean; members: { handle: string; label: string }[] }; messages: PeerMessage[] }

/** The store has no etag, so If-Match is the wildcard the header check needs (as in nodes.client). */
const post = <T>(verb: string, body: unknown = {}) => sendJson<T>("POST", `${PEERS_PATH}/${verb}`, body, "*");

export const fetchPeers = () => apiJson<PeersOverview>("GET", PEERS_PATH);
export const fetchThreads = () => apiJson<{ threads: PeerThread[] }>("GET", `${PEERS_PATH}/threads`);

export const postToThread = (thread: string, text: string) => post<{ id: string; notes: string[] }>("post", { thread, text });
export const openThread = (handle: string, text: string, title: string) => post<{ thread: string; notes: string[] }>("open", { handle, text, title });
export const renameDevice = (name: string) => post<{ name: string }>("name", { name });
export const hideProjects = (projects: string[]) => post<{ hidden: string[] }>("hide", { projects });
export const setBlocked = (device: string, blocked: boolean) => post<unknown>(blocked ? "block" : "unblock", { device });
export const unlinkDevice = (device: string) => post<unknown>("unlink", { device });
export const makeInvite = (mine: boolean) => post<{ link: string; expiresAt: number }>("invite", { mine });
const CODE = /(?<![0-9A-Z-])(?:CM-LINK:)?[0-9A-Z]{16}-[0-9A-Z]{16}(?![0-9A-Z-])/i;
/** The invite code inside any text: the bare code, the whole message it came in, or an old join link. Null without a whole one. */
export const findCode = (text: string): string | null => CODE.exec(text.replace(/%3A/gi, ":"))?.[0] ?? null;
/** The body of a join: `mine: true` only when the owner ticked it, never by default. */
export const joinBody = (link: string, mine: boolean) => (mine ? { link, mine: true } : { link });
/** A refused join, worded for the Join field (the server's refusal is in `cause`). */
export class JoinRefused extends Error {
  /** `final`: the same code can never work here, so there is nothing to try again. */
  constructor(message: string, cause: unknown, readonly final = false) {
    super(message, { cause });
    this.name = "JoinRefused";
  }
}
/** The plain sentence for a known join refusal (peers.invite.ts), or null for any other. */
export function joinRefusal(code: string | undefined, serverMessage: string): string | null {
  if (code === "not_found") return SAY().usedCode;
  if (/^not an invite link/.test(serverMessage)) return SAY().badCode;
  if (/made on this device/.test(serverMessage)) return SAY().ownCode;
  if (/too many wrong attempts/.test(serverMessage)) return SAY().manyTries;
  return null;
}
export const joinWithLink = (link: string, mine = false) => post<{ contact: { deviceId: string; name: string } }>("join", joinBody(link, mine)).catch((e: unknown) => {
  if (!(e instanceof ApiWriteError)) throw e;
  const known = joinRefusal(e.code, e.serverMessage);
  throw new JoinRefused(known ?? COULDNT()(SAY().joinIt, e.serverMessage), e, known !== null && !/too many wrong attempts/.test(e.serverMessage));
});
export const refreshDirectories = () => post<{ stale: string[] }>("refresh");
export const acceptDevice = (device: string) => post<unknown>("accept", { device });
export const cancelInvite = (invite: string) => post<{ cancelled: string }>("cancel", { invite });
/** One permission change; only the fields given are sent (the server keeps the rest). */
export type PermsPatch = Partial<{ directory: boolean; call: boolean; projects: string[]; deny: string[]; direct: boolean }>;
export const permsBody = (device: string, patch: PermsPatch) => ({ device, ...patch });
/** True when the device may reach `project`: in its allow-list (null = every project) and not denied. */
export const sharesProject = (p: PeerPerms, project: string): boolean =>
  (p.projects === null || p.projects.includes(project)) && !(p.deny ?? []).includes(project);
/** The shared-projects list after ticking or unticking `project`; `all` stands in for "every project" (perms.projects null). */
export function toggleProject(p: PeerPerms, all: string[], project: string): string[] {
  const shared = p.projects ?? all;
  return shared.includes(project) ? shared.filter((x) => x !== project) : [...shared, project];
}
/**
 * The change for ticking or unticking `project`. Unticking adds it to `deny`, so projects made later stay open; ticking takes it out
 * of `deny` and, under an older allow-list, adds it there too.
 */
export function projectPatch(p: PeerPerms, project: string): PermsPatch {
  const deny = p.deny ?? [];
  if (sharesProject(p, project)) return { deny: [...deny, project] };
  const patch: PermsPatch = { deny: deny.filter((x) => x !== project) };
  if (p.projects !== null && !p.projects.includes(project)) patch.projects = [...p.projects, project];
  return patch;
}
/** How long a mute lasts, as the server takes it (peers.review.command.ts MUTE_FOR); "off" lifts it. */
export type MuteFor = "1h" | "8h" | "1d" | "forever" | "off";
export const MUTE_CHOICES: readonly { value: MuteFor; label: string }[] = [
  { value: "off", label: "Not muted" }, { value: "1h", label: "1 hour" }, { value: "8h", label: "8 hours" }, { value: "1d", label: "1 day" }, { value: "forever", label: "Forever" },
];
/** Mutes one contact (`device`) or thread (`thread`): no sound and no Telegram; its messages still wait for review. */
export const muteTarget = (target: { device: string } | { thread: string }, span: MuteFor) => post<{ mutedUntil: number | null }>("mute", { ...target, for: span });
export const setPerms =(device: string, patch: PermsPatch) => post<{ contact: { perms: PeerPerms } }>("perms", permsBody(device, patch));

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
/** A manager's name as the thread list writes it (peers.api.review.ts person). */
export const managerName = (m: Pick<PeerManager, "call" | "name" | "label">): string => (m.call ? capital(m.call) : m.name ?? m.label);
/** Who a new conversation with a device goes to, and whose face stands for it: its Central, else a manager that has not ended, else the first one. */
export function mainManager(projects: readonly PeerProject[]): PeerManager | null {
  const all = projects.flatMap((p) => p.managers);
  return all.find((m) => managerName(m) === CENTRAL_NAME || m.name === CENTRAL_NAME) ?? all.find((m) => m.status !== "exited") ?? all[0] ?? null;
}

/** The People sections: own devices, accepted friends, and friends waiting for Accept. Each is sorted by name. */
export function groupContacts(contacts: PeerContact[]): { mine: PeerContact[]; friends: PeerContact[]; requests: PeerContact[] } {
  const sorted = [...contacts].sort((a, b) => a.name.localeCompare(b.name));
  return {
    mine: sorted.filter((c) => c.state !== "pending" && c.trust === "mine"),
    friends: sorted.filter((c) => c.state !== "pending" && c.trust !== "mine"),
    requests: sorted.filter((c) => c.state === "pending"),
  };
}

/** Friend invites the owner made (listed with Show QR and Cancel), and how many others are open (own-device and automatic links, a muted line). */
export function splitInvites(invites: PeerInvite[]): { friends: PeerInvite[]; others: number } {
  const friends = invites.filter((i) => i.trust === "contact" && !i.auto);
  return { friends, others: invites.length - friends.length };
}

/** "14:20": a time today, 24-hour, the same on every locale. */
export const clock = (at: number): string => {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

/** The first version that knows `peers`: a node older than this cannot link. */
export const PEERS_MIN_VERSION = "3.26";
const OLD_NODE = /older claude-manager|without `peers`|unknown command/i;
const REASON_MAX = 80;

/** "Linking… needs 3.26+ · retry 14:20": why a node is not linked yet, from its last attempt. */
export function linkingLabel(l: PeerLinking): string {
  const t = SAY();
  const why = !l.reason ? "" : OLD_NODE.test(l.reason) ? t.needs(PEERS_MIN_VERSION) : l.reason.slice(0, REASON_MAX);
  if (l.retryAt === null) return `${t.notLinked}${why ? ` · ${why}` : ""}`;
  return `${t.linking}${why ? ` ${why}` : ""} · ${t.retry(clock(l.retryAt))}`;
}

const SAY = words(
  {
    mine: "Mine", friend: "Friend", blockedMark: "Blocked",
    getting: "Getting its managers…", offline: "Offline: its managers show when it is back",
    blocked: "Blocked. Nothing they write reaches you.", joined: (name: string) => `${name} joined with your code. Accept, then you can write to each other.`,
    unheard: (name: string) => `${name} has not answered yet. You can write: your messages are kept.`,
    none: "No managers there yet.", shareNone: (name: string) => `You can write to ${name}. They share no managers yet.`,
    online: "Online", unseen: "Not seen yet", seenMin: (n: number) => `Seen ${n}m ago`, seenHours: (n: number) => `Seen ${n}h ago`, seenDays: (n: number) => `Seen ${n}d ago`,
    usedCode: "This code was already used or has expired. Ask for a new one.", badCode: "This is not a valid code. It looks like cm-link:… Check it and try again.",
    ownCode: "This code was made on this device. Enter it on the other device.", manyTries: "Too many wrong tries. Wait a few minutes, then try again.",
    joinIt: "join with this code", needs: (version: string) => `needs ${version}+`, notLinked: "Not linked", linking: "Linking…", retry: (at: string) => `retry ${at}`,
    projects: (n: number) => `${n} project${n === 1 ? "" : "s"}`,
    phoneManage: "On your phone you can invite a friend and block. The rest works on your computer.",
  },
  {
    mine: "Milik Anda", friend: "Teman", blockedMark: "Diblokir",
    getting: "Mengambil list manager…", offline: "Offline: manager-nya tampil saat ia kembali",
    blocked: "Diblokir. Tulisannya tidak sampai ke Anda.", joined: (name) => `${name} bergabung dengan kode Anda. Terima, lalu kalian bisa saling menulis.`,
    unheard: (name) => `${name} belum menjawab. Anda bisa menulis: pesan Anda disimpan.`,
    none: "Belum ada manager di sana.", shareNone: (name) => `Anda bisa menulis ke ${name}. Belum ada manager yang dibagikan.`,
    online: "Online", unseen: "Belum pernah terlihat", seenMin: (n) => `Terlihat ${fmtInt(n)} mnt lalu`, seenHours: (n) => `Terlihat ${fmtInt(n)} jam lalu`, seenDays: (n) => `Terlihat ${fmtInt(n)} hari lalu`,
    usedCode: "Kode ini sudah dipakai atau sudah kedaluwarsa. Minta kode baru.", badCode: "Kode ini tidak valid. Bentuknya cm-link:… Periksa lalu coba lagi.",
    ownCode: "Kode ini dibuat di perangkat ini. Masukkan di perangkat yang lain.", manyTries: "Terlalu banyak percobaan salah. Tunggu beberapa menit, lalu coba lagi.",
    joinIt: "bergabung dengan kode ini", needs: (version) => `perlu ${version}+`, notLinked: "Belum terhubung", linking: "Menghubungkan…", retry: (at) => `coba lagi ${at}`,
    projects: (n) => `${fmtInt(n)} proyek`,
    phoneManage: "Di ponsel Anda bisa mengundang teman dan memblokir. Selebihnya dilakukan di komputer Anda.",
  },
);

/** "Mine · Online", "Friend · Seen 5m ago", with " · Blocked" when blocked. */
export function deviceLine(c: PeerContact, now: number): string {
  const t = SAY();
  return `${c.trust === "mine" ? t.mine : t.friend} · ${presenceText(c, now)}${c.blocked ? ` · ${t.blockedMark}` : ""}`;
}

/** "2 projects", "1 project", "" for none. */
export const projectCount = (n: number): string => (n === 0 ? "" : SAY().projects(n));

/** What a paired phone may change about people, and so why joining, Accept, Unlink, muting and what others see are off there (server: PHONE_VERBS). */
export const PHONE_MANAGE_HINT = SAY("en").phoneManage;
/** That line when the page is open on a paired phone; undefined where everything is allowed. */
export const phoneHint = (place: { local: boolean | null; tunnel: boolean }): string | undefined => (place.local === false && !place.tunnel ? SAY().phoneManage : undefined);

/** Why an accepted contact shows no managers yet (the host asks for them by itself); null once its list is here. */
export function unlistedLine(c: Pick<PeerContact, "listed" | "blocked" | "state" | "online" | "lastSeen">): string | null {
  if (c.listed !== false || c.blocked || c.state === "pending") return null;
  return c.online || c.lastSeen === null ? SAY().getting : SAY().offline; // never seen: just linked
}

/** What to know about someone before writing to them, in one sentence; null when nothing is out of the ordinary. */
export function contactLine(c: PeerContact): string | null {
  const t = SAY();
  if (c.blocked) return t.blocked;
  if (c.state === "pending") return t.joined(c.name);
  if (c.heard === false) return t.unheard(c.name);
  const unlisted = unlistedLine(c);
  if (unlisted || c.projects.some((p) => p.managers.length > 0)) return unlisted;
  return c.trust === "mine" ? t.none : t.shareNone(c.name);
}

/** "online", "seen 5m ago" or "not seen yet". */
export function presenceText(c: Pick<PeerContact, "online" | "lastSeen">, now: number): string {
  const t = SAY();
  if (c.online) return t.online;
  if (c.lastSeen === null) return t.unseen;
  const min = Math.max(1, Math.round((now - c.lastSeen) / 60_000));
  return min < 60 ? t.seenMin(min) : min < 1440 ? t.seenHours(Math.round(min / 60)) : t.seenDays(Math.round(min / 1440));
}
