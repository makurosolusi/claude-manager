import type { ManagerRow } from "../../server/managers.types.ts";
import { fmtProject, fmtRelative } from "./format.ts";
import { managerStatus } from "./managers.status.ts";
import { chatTitle } from "./workspace.use.ts";

// The minimized chats: a tray of compact items under the chat. A chat in the tray runs on as before (the host keeps it going and
// notifies as usual); the tray only remembers which chats the owner put away, newest first, and reads their live state.

/** localStorage key of the tray (this browser on this machine): a JSON list of entries, newest first. */
export const TRAY_KEY = "cm-chat-tray";
/** Keyboard shortcut of the header's minimize button (⌥ combinations never act inside a text field, like the sidebar's). */
export const TRAY_SHORTCUT = "⌥M";
/** Items the tray shows side by side; the rest wait in the "+N" menu. */
export const TRAY_VISIBLE = 3;
/** Most chats the tray remembers. */
export const TRAY_MAX = 20;
/** Below this viewport width the tray is a bottom-sheet handle. */
export const TRAY_NARROW_PX = 768;
/** Length of the open and close animation, in ms (none under prefers-reduced-motion). */
export const TRAY_ANIM_MS = 150;

/** A minimized chat: its manager id, its project (to reopen it there) and when it was put away (newer activity counts as unread). */
export interface TrayEntry { id: string; root: string; at: string }
export type TrayStatus = "working" | "needs" | "idle";
/** What one tray item shows. */
export interface TrayItem { id: string; root: string; title: string; where: string; status: TrayStatus; unread: boolean; line: string }

export const STATUS_WORDS: Record<TrayStatus, string> = { working: "Working", needs: "Needs you", idle: "Idle" };

const isEntry = (v: unknown): v is TrayEntry => {
  const e = v as Partial<TrayEntry> | null;
  return !!e && typeof e.id === "string" && typeof e.root === "string" && typeof e.at === "string";
};

/** The remembered tray; unreadable, blocked or junk storage means an empty tray. */
export function readTray(): TrayEntry[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(TRAY_KEY) ?? "[]");
    return Array.isArray(list) ? list.filter(isEntry).slice(0, TRAY_MAX) : [];
  } catch { return []; }
}

/** Saves the tray; blocked storage only loses the memory. */
export function writeTray(list: readonly TrayEntry[]): void {
  try { localStorage.setItem(TRAY_KEY, JSON.stringify(list)); } catch { /* storage blocked: the tray holds for this page view only */ }
}

/** `entry` at the front (a chat is in the tray once), the oldest dropped past the limit. */
export const addEntry = (list: readonly TrayEntry[], entry: TrayEntry): TrayEntry[] => [entry, ...list.filter((e) => e.id !== entry.id)].slice(0, TRAY_MAX);
export const removeEntry = (list: readonly TrayEntry[], id: string): TrayEntry[] => list.filter((e) => e.id !== id);

/** The status the tray shows for a manager: needs you, working (a turn or a worker runs) or idle. */
export function trayStatus(m: ManagerRow, now: number): TrayStatus {
  const key = managerStatus(m, now, m.workers ?? 0).key;
  if (key === "needs_you") return "needs";
  return key === "working" || key === "starting" || (m.workers ?? 0) > 0 ? "working" : "idle";
}

/** The computer the dashboard runs on, for the "machine · project" line (a loopback address reads as "this computer"). */
export function machineLabel(host: string = typeof location === "undefined" ? "" : location.hostname): string {
  const name = host.replace(/\.localhost$/, "");
  return !name || ["localhost", "127.0.0.1", "[::1]"].includes(name) ? "this computer" : name;
}

/** The project's folder name ("/Users/me/acme/web" → "web"). */
const projectName = (cwd: string | null | undefined): string => fmtProject(cwd).split("/").at(-1) ?? "—";

/** Tray items for the entries whose chat is still live, in entry order. `except` (the chat on screen) never shows. */
export function trayItems(entries: readonly TrayEntry[], managers: readonly ManagerRow[], now: number, machine: string, except?: string): TrayItem[] {
  const byId = new Map(managers.map((m) => [m.id, m]));
  return entries.flatMap((e) => {
    const m = byId.get(e.id);
    if (!m || e.id === except) return [];
    const status = trayStatus(m, now);
    const st = managerStatus(m, now, m.workers ?? 0);
    const line = status === "needs" ? `Needs you · ${st.reason ?? "waiting for an answer"}` : `${st.label} · ${fmtRelative(m.lastEventAt ?? m.createdAt, now)}`;
    return [{ id: e.id, root: e.root, title: chatTitle(m), where: `${machine} · ${projectName(m.cwd)}`, status, unread: status === "idle" && !!m.lastEventAt && m.lastEventAt > e.at, line }];
  });
}

/** The first `visible` items and the rest (the "+N" menu). */
export const splitTray = <T>(items: readonly T[], visible: number = TRAY_VISIBLE): { shown: T[]; more: T[] } => ({ shown: items.slice(0, visible), more: items.slice(visible) });

/** The badge of an item: "Needs you", "New", or none. */
export const badgeOf = (i: Pick<TrayItem, "status" | "unread">): string | null => (i.status === "needs" ? "Needs you" : i.unread ? "New" : null);

/** The minimize shortcut: ⌥M with no other modifier, never while typing or composing. Esc never minimizes. */
export function trayKey(e: Pick<KeyboardEvent, "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "isComposing">, editable: boolean): boolean {
  return e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.isComposing && !editable && e.code === "KeyM";
}
