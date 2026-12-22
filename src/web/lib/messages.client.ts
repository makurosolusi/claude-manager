import { sendJson } from "./api.write.ts";
import { fetchPeers, fetchThreads, PEERS_PATH, type PeersOverview } from "./peers.client.ts";
import { apiJson } from "./workspace.files.ts";

// The Messages page's calls: the review queue of friends' messages (server: peers.api.review.ts). Everything here except the
// contact names was written by another device: render it as text only, never as markdown or HTML.

/** "direct": shown to the owner and answered by the reply desk, hidden from managers until the owner says so. */
export type ReviewState = "waiting" | "forwarded" | "redirected" | "rejected" | "expired" | "limited" | "direct";
/** How the automatic reply to a friend's message went ("running" also while it is queued). */
export type DeskState = "running" | "replied" | "quiet" | "failed" | "off";
/** What a message needs from the owner. `answer`: a friend answered our manager's question, and one tap (forward) hands it over. */
export interface MessageReview { id: string; state: ReviewState; ask: string | null; expiresAt: number; answer?: true }
export interface ReviewItem {
  id: string; fromDevice: string; msgId: string; threadId: string; target: string; toHandle: string | null; state: ReviewState;
  at: number; expiresAt: number; decidedAt: number | null; decidedBy: string | null; tag: string; name: string | null;
  /** What the friend asks for, in one line; absent or null when the reply desk did not raise it. */ ask?: string | null;
  desk?: DeskState | null;
  /** The message's text and file as stored here (null when its body is gone). */ text?: string | null; file?: ReviewFile | null;
}
/** `devicesOff`: device ids whose managers may not talk with ours (the server's settingsView). */
export interface MessageSettings { talk: boolean; stopAll: boolean; expiryDays: number; managersOff: string[]; devicesOff?: string[] }
/** One change to the settings: the global ones, or talk for one device or one manager (peers.review.command.ts changeSettings). */
export type SettingsPatch = Partial<Pick<MessageSettings, "talk" | "stopAll" | "expiryDays">> & { device?: string; manager?: string };
export interface AuditEntry { seq: number; at: number; actor: string; action: string; device: string | null; thread: string | null; msg: string | null; detail: string | null }
/** One waiting item with what the page shows next to it: the thread's title and the message text (null when not stored here). */
/** The file a waiting message carries: name (the sender chose it), type and size as checked here. */
export interface ReviewFile { name: string; type: string; size: number; sha256: string }
export interface ReviewRow extends ReviewItem { title: string | null; text: string | null; file?: ReviewFile | null; /** When the thread's mute ends. */ mutedUntil?: number | null }
export type ReviewAction = "forward" | "redirect" | "reject" | "reject-block";

/** The days a message may wait, as the server checks them (peers.review.command.ts MAX_EXPIRY_DAYS). */
export const EXPIRY_DAYS_MIN = 1;
export const EXPIRY_DAYS_MAX = 365;
/** Rows one audit page holds (peers.audit.ts AUDIT_PAGE): a full page means there may be older ones. */
export const AUDIT_PAGE = 100;

/** The store has no etag, so If-Match is the wildcard the header check needs (as in peers.client). */
const write = <T>(method: "POST" | "PATCH", verb: string, body: unknown) => sendJson<T>(method, `${PEERS_PATH}/${verb}`, body, "*");

export const fetchReview = (state: ReviewState = "waiting") =>
  apiJson<{ items: ReviewItem[]; settings: MessageSettings }>("GET", `${PEERS_PATH}/review?state=${encodeURIComponent(state)}`);
export const fetchAudit = (before?: number) =>
  apiJson<{ entries: AuditEntry[] }>("GET", `${PEERS_PATH}/audit${before === undefined ? "" : `?before=${before}`}`);
export const actOn = (action: ReviewAction, id: string, to?: string) =>
  write<{ item: ReviewItem; delivered: boolean; relay?: string }>("POST", action, to === undefined ? { id } : { id, to });
export const saveSettings = (patch: SettingsPatch) =>
  write<MessageSettings>("PATCH", "message-settings", patch);

/** The waiting list: each item carries its message's text and file (the server reads them by sender and id); titles and mutes come from the thread list. */
export async function loadReview(): Promise<{ rows: ReviewRow[]; settings: MessageSettings; overview: PeersOverview }> {
  const [review, list, overview] = await Promise.all([fetchReview(), fetchThreads(), fetchPeers()]);
  const titles = new Map(list.threads.map((t) => [t.id, t.title]));
  const muted = new Map(list.threads.map((t) => [t.id, t.mutedUntil ?? null]));
  const rows = review.items.map((i) => ({ ...i, title: titles.get(i.threadId) ?? null, text: i.text ?? null, file: i.file ?? null, mutedUntil: muted.get(i.threadId) ?? null }));
  return { rows, settings: review.settings, overview };
}

/** Every manager the owner may send a message to instead: this device's and its contacts', by handle. */
export function managerChoices(o: PeersOverview): { handle: string; label: string }[] {
  const mine = o.me.projects.flatMap((p) => p.managers.map((m) => ({ handle: m.handle, label: `${m.call ?? m.label}@${p.project}` })));
  const theirs = o.contacts.filter((c) => !c.blocked && c.state === "active")
    .flatMap((c) => c.projects.flatMap((p) => p.managers.map((m) => ({ handle: m.handle, label: `${m.call ?? m.label}@${p.project} (${c.name})` }))));
  return [...mine, ...theirs];
}

const MIN = 60_000, HOUR = 3_600_000, DAY = 86_400_000;
/** "5 min", "3 h", "2 d": a span, rounded the way the CLI says it. */
export const span = (ms: number): string => (ms < HOUR ? `${Math.max(1, Math.round(ms / MIN))} min` : ms < DAY ? `${Math.round(ms / HOUR)} h` : `${Math.round(ms / DAY)} d`);
/** "5 min ago · expires in 6 d", or "expired" once the time has passed. */
export const ageLine = (r: Pick<ReviewItem, "at" | "expiresAt">, now: number): string =>
  `${span(now - r.at)} ago · ${r.expiresAt > now ? `expires in ${span(r.expiresAt - now)}` : "expired"}`;
/** "budi-mbp #A1B2", or "Unknown device #A1B2" for a device that is no contact. */
export const senderLabel = (r: Pick<ReviewItem, "name" | "tag">): string => `${r.name ?? "Unknown device"} #${r.tag}`;
/** A manager handle ("<device>/<name>") as the owner reads it: the name, or the whole handle when it has no device part. */
export const handleName = (h: string): string => h.slice(h.indexOf("/") + 1) || h;

const ACTION_TEXT: Record<string, string> = {
  forward: "Let through", redirect: "Redirected", reject: "Rejected", "reject-block": "Rejected and blocked", expire: "Expired", settings: "Changed settings", mute: "Changed a mute",
  "arrive-waiting": "Arrived, waits for review", "arrive-forwarded": "Arrived, let through by a rule", "arrive-rejected": "Arrived, turned away",
  "arrive-limited": "Arrived too fast, held back",
};
/** The audit action in plain words; unknown codes show as they are. */
export const actionText = (a: string): string => ACTION_TEXT[a] ?? a;
