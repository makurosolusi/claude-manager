import { useSyncExternalStore } from "react";
import { animalOf } from "@/components/manager.avatar.tsx";
import { managerDocument } from "@/managers/manager.drawing.ts";
import { LOOKS, type Look } from "@/managers/manager.looks.ts";
import { words } from "../../lang/lang.ts";
import { conversationHref, personHref } from "./inbox.conversations.ts";
import { addKeys, frameKey, readKeys, type PeerMessage } from "./peer.notice.ts";
import { isSecureContext, secureHint } from "./secure.context.ts";

// The browser's own notification for a message from another device, and how the owner wants to hear of messages (this browser only).

export interface MessagePrefs { popup: boolean; system: boolean; text: boolean }
export const DEFAULT_PREFS: MessagePrefs = { popup: true, system: true, text: true };
const PREFS_KEY = "cm.messages.notify";
/** Set by the tab in front, so a tab behind it stays quiet. */
const FRONT_KEY = "cm.peer.front";
const NOTIFIED_KEY = "cm.peer.notified";
/** Set once the question about background notifications was closed or answered: it is asked once. */
const OFFERED_KEY = "cm.messages.offered";
/** How long a tab behind waits for the one in front to speak up. */
export const FRONT_WAIT_MS = 600;
const ICON_PX = 96;
const PERSON_ICON_PX = 128;
/** A face not drawn by then is left out, so the notification is not seen to wait for it. */
const ICON_WAIT_MS = 300;

export function parsePrefs(raw: string | null): MessagePrefs {
  try {
    const v = JSON.parse(raw ?? "{}") as Partial<MessagePrefs> | null;
    return { popup: v?.popup !== false, system: v?.system !== false, text: v?.text !== false };
  } catch {
    return DEFAULT_PREFS; // a corrupt entry reads as the defaults
  }
}

const read = (): string | null => { try { return localStorage.getItem(PREFS_KEY); } catch { return null; } };
const listeners = new Set<() => void>();
let cached: { raw: string | null; prefs: MessagePrefs } | null = null;
export function getPrefs(): MessagePrefs {
  const raw = read();
  if (cached?.raw !== raw) cached = { raw, prefs: parsePrefs(raw) };
  return cached.prefs;
}
export function setPrefs(patch: Partial<MessagePrefs>): void {
  const next = { ...getPrefs(), ...patch };
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(next));
  } catch (err) {
    console.warn(`messages: could not save the notification settings: ${err instanceof Error ? err.message : String(err)}`);
  }
  listeners.forEach((l) => l());
}
function subscribe(l: () => void) {
  listeners.add(l);
  globalThis.addEventListener?.("storage", l);
  return () => { listeners.delete(l); globalThis.removeEventListener?.("storage", l); };
}
export const usePrefs = (): MessagePrefs => useSyncExternalStore(subscribe, getPrefs, () => DEFAULT_PREFS);

/** The answer when it could not be stored, so the question still goes away on this page. */
let offeredUnsaved = false;
const offered = (): boolean => { try { return offeredUnsaved || localStorage.getItem(OFFERED_KEY) !== null; } catch { return offeredUnsaved; } };
export function markOffered(): void {
  try {
    localStorage.setItem(OFFERED_KEY, "1");
  } catch (err) {
    offeredUnsaved = true;
    console.warn(`messages: could not save that notifications were offered: ${err instanceof Error ? err.message : String(err)}`);
  }
  listeners.forEach((l) => l());
}
export const useOffered = (): boolean => useSyncExternalStore(subscribe, offered, () => false);

/** "insecure": the browser allows none on this address (plain http that is not this computer). */
export type Permission = "granted" | "ask" | "blocked" | "insecure" | "unsupported";
interface Win { isSecureContext?: boolean; Notification?: { permission: NotificationPermission } }
export function permissionOf(w: Win = globalThis as Win): Permission {
  if (!isSecureContext(w)) return "insecure";
  if (!w.Notification) return "unsupported";
  return w.Notification.permission === "granted" ? "granted" : w.Notification.permission === "denied" ? "blocked" : "ask";
}
/** The plain-http notifications line from the shared helper, with this page's port; the fallback covers non-browser code. */
export const INSECURE_LINE = secureHint("notifications") ?? secureHint("notifications", { isSecureContext: false })!;
export const BLOCKED_LINE = "Blocked by the browser. Allow Notifications for this site (the icon left of the address), then reload.";
export const UNSUPPORTED_LINE = "This browser has no system notifications.";
const OFFER = words({ line: "Show messages also while this tab is in the background?" }, { line: "Tampilkan pesan juga saat tab ini di latar belakang?" });
export const OFFER_LINE = (): string => OFFER().line;

/** Call from a click only. */
export async function askPermission(): Promise<Permission> {
  try {
    await Notification.requestPermission();
  } catch (err) {
    console.warn(`messages: could not ask to show notifications: ${err instanceof Error ? err.message : String(err)}`);
  }
  listeners.forEach((l) => l());
  return permissionOf();
}
export const usePermission = (): Permission => useSyncExternalStore(subscribe, () => permissionOf(), () => "ask" as const);

/** A person's still face as a 128 px PNG. No picture after `ICON_WAIT_MS` or on any failure: the notification comes either way. */
async function personIcon(look: Look): Promise<string | undefined> {
  try {
    const img = new Image();
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(managerDocument(look, PERSON_ICON_PX))}`;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`not drawn within ${ICON_WAIT_MS} ms`)), ICON_WAIT_MS); });
    await Promise.race([img.decode(), late]).finally(() => clearTimeout(timer));
    const canvas = Object.assign(document.createElement("canvas"), { width: PERSON_ICON_PX, height: PERSON_ICON_PX });
    const ctx = canvas.getContext("2d");
    if (!ctx) return undefined;
    ctx.drawImage(img, 0, 0, PERSON_ICON_PX, PERSON_ICON_PX);
    return canvas.toDataURL("image/png");
  } catch (err) {
    console.warn(`messages: the face for a notification was not drawn: ${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  }
}

/** The manager's face as the notification's icon; undefined draws none. */
export function faceIcon(animal: string | null): string | undefined | Promise<string | undefined> {
  const look = animal ? LOOKS.get(animal) : undefined;
  if (look) return personIcon(look);
  const a = animalOf(animal);
  if (!a) return undefined;
  const canvas = Object.assign(document.createElement("canvas"), { width: ICON_PX, height: ICON_PX });
  const ctx = canvas.getContext("2d");
  if (!ctx) return undefined;
  ctx.fillStyle = `hsl(${a.hue} 65% 88%)`;
  ctx.beginPath();
  ctx.arc(ICON_PX / 2, ICON_PX / 2, ICON_PX / 2, 0, Math.PI * 2);
  ctx.fill();
  ctx.font = `${ICON_PX * 0.6}px sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(a.emoji, ICON_PX / 2, ICON_PX / 2 + 4);
  return canvas.toDataURL("image/png");
}

export interface SystemText { title: string; body: string; animal: string | null }

export interface SystemDeps {
  front: () => boolean;
  permission: () => Permission;
  prefs: () => MessagePrefs;
  storage?: Pick<Storage, "getItem" | "setItem">;
  wait: (ms: number) => Promise<unknown>;
  show: (title: string, options: NotificationOptions, onClick: () => void) => void;
  icon: (animal: string | null) => string | undefined | Promise<string | undefined>;
  go: (href: string) => void;
}

const browserDeps: SystemDeps = {
  front: () => document.visibilityState === "visible" && document.hasFocus(),
  permission: () => permissionOf(),
  prefs: getPrefs,
  wait: (ms) => new Promise((r) => setTimeout(r, ms)),
  show: (title, options, onClick) => {
    const n = new Notification(title, options);
    n.onclick = () => { n.close(); onClick(); };
  },
  icon: faceIcon,
  go: (href) => { window.focus(); location.hash = href; },
};

/**
 * Shows the message as a system notification, once per message in this browser and only while no tab is in front. One tag per
 * conversation, so a second message replaces the first. Silent: the dashboard or the host already makes the sound.
 */
export const notifySystem = (m: PeerMessage, text: () => Promise<SystemText>, d: SystemDeps = browserDeps): Promise<boolean> =>
  notifyOnce({ key: frameKey(m), about: `message ${m.id}`, tag: `cm-message-${m.threadId}`, href: conversationHref(`t:${m.threadId}`) }, text, d);

/** All the notification of a private chat says: it can stand on a locked screen or in a shared one, so no name and no text. */
export const CHAT_NOTICE = "New chat message";
/** The same for a chat between people; `at` is the newest message's time. */
export const notifyChat = (device: string, at: number, d: SystemDeps = browserDeps): Promise<boolean> =>
  notifyOnce({ key: `p:${device}:${at}`, about: "a chat", tag: "cm-people-chat", href: personHref(device) }, async () => ({ title: CHAT_NOTICE, body: "", animal: null }), d);

interface Once { key: string; /** For the log; never content. */ about: string; tag: string; href: string }
async function notifyOnce({ key, about, tag, href }: Once, text: () => Promise<SystemText>, d: SystemDeps): Promise<boolean> {
  if (d.front()) {
    addKeys(FRONT_KEY, [key], d.storage);
    return false;
  }
  if (!d.prefs().system || d.permission() !== "granted") return false;
  await d.wait(FRONT_WAIT_MS);
  const { title, body, animal } = await text();
  if (d.front() || readKeys(FRONT_KEY, d.storage).includes(key) || readKeys(NOTIFIED_KEY, d.storage).includes(key)) return false;
  addKeys(NOTIFIED_KEY, [key], d.storage);
  try {
    d.show(title, { body, icon: await d.icon(animal), tag, silent: true }, () => d.go(href));
    return true;
  } catch (err) {
    console.warn(`messages: the system notification for ${about} did not show: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}
