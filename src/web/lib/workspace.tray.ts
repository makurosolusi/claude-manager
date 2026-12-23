import { words } from "../../lang/lang.ts";
import type { ManagerRow } from "../../server/managers.types.ts";
import { fmtProject, fmtRelative } from "./format.ts";
import { stateOfRow } from "./workspace.sidebar.model.ts";
import { chatWords } from "./workspace.sidebar.words.ts";
import { chatTitle } from "./workspace.use.ts";

// The minimized chats: a row of small items under the chat. A chat in it runs on as before (the host keeps it going and notifies as
// usual); the row only remembers which chats the owner put away, newest first, and reads their live state.

/** localStorage key of the minimized chats (this browser): a JSON list of entries, newest first. */
export const TRAY_KEY = "cm-chat-tray";
export const TRAY_SHORTCUT = "⌥M";
/** Items shown side by side; the rest wait in the "+N" menu. */
export const TRAY_VISIBLE = 3;
/** Most chats remembered. */
export const TRAY_MAX = 20;

const SAY = words(
  { idle: "Idle", needs: "Needs you", fresh: "New", here: "this computer" },
  { idle: "Diam", needs: "Menunggu Anda", fresh: "Baru", here: "komputer ini" },
);

/** A minimized chat: its manager id, its project (to reopen it there) and when it was put away (newer activity counts as unread). */
export interface TrayEntry { id: string; root: string; at: string }
export type TrayStatus = "working" | "needs" | "idle";
/** What one item shows. */
export interface TrayItem { id: string; root: string; title: string; where: string; status: TrayStatus; unread: boolean; line: string }

const isEntry = (v: unknown): v is TrayEntry => {
  const e = v as Partial<TrayEntry> | null;
  return !!e && typeof e.id === "string" && typeof e.root === "string" && typeof e.at === "string";
};

/** The remembered chats; unreadable, blocked or junk storage means none. */
export function readTray(): TrayEntry[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(TRAY_KEY) ?? "[]");
    return Array.isArray(list) ? list.filter(isEntry).slice(0, TRAY_MAX) : [];
  } catch { return []; }
}

export function writeTray(list: readonly TrayEntry[]): void {
  try { localStorage.setItem(TRAY_KEY, JSON.stringify(list)); } catch { /* storage blocked: the row holds for this page view only */ }
}

/** `entry` at the front (a chat is there once), the oldest dropped past the limit. */
export const addEntry = (list: readonly TrayEntry[], entry: TrayEntry): TrayEntry[] => [entry, ...list.filter((e) => e.id !== entry.id)].slice(0, TRAY_MAX);
export const removeEntry = (list: readonly TrayEntry[], id: string): TrayEntry[] => list.filter((e) => e.id !== id);

/** The computer the dashboard runs on, for the "computer · project" line. */
export function machineLabel(host: string = typeof location === "undefined" ? "" : location.hostname): string {
  const name = host.replace(/\.localhost$/, "");
  return !name || ["localhost", "127.0.0.1", "[::1]"].includes(name) ? SAY().here : name;
}

/** Items for the entries whose chat is still live, in entry order. `except` (the chat on screen) never shows. */
export function trayItems(entries: readonly TrayEntry[], managers: readonly ManagerRow[], now: number, machine: string, except?: string): TrayItem[] {
  const byId = new Map(managers.map((m) => [m.id, m]));
  return entries.flatMap((e) => {
    const m = byId.get(e.id);
    if (!m || e.id === except) return [];
    const state = stateOfRow(m);
    const status: TrayStatus = state.state === "waiting" ? "needs" : state.state === "working" ? "working" : "idle";
    return [{
      id: e.id, root: e.root, title: chatTitle(m), where: `${machine} · ${fmtProject(m.cwd).split("/").at(-1) ?? "—"}`, status,
      unread: status === "idle" && !!m.lastEventAt && m.lastEventAt > e.at, line: `${chatWords(state) || SAY().idle} · ${fmtRelative(m.lastEventAt ?? m.createdAt, now)}`,
    }];
  });
}

/** The first `TRAY_VISIBLE` items and the rest (the "+N" menu). */
export const splitTray = <T>(items: readonly T[]): { shown: T[]; more: T[] } => ({ shown: items.slice(0, TRAY_VISIBLE), more: items.slice(TRAY_VISIBLE) });

/** The badge of an item: "Needs you", "New", or none. */
export const badgeOf = (i: Pick<TrayItem, "status" | "unread">): string | null => (i.status === "needs" ? SAY().needs : i.unread ? SAY().fresh : null);

/** The minimize shortcut: ⌥M with no other modifier, never while typing or composing. Esc never minimizes. */
export const trayKey = (e: Pick<KeyboardEvent, "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "isComposing">, editable: boolean): boolean =>
  e.altKey && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.isComposing && !editable && e.code === "KeyM";
