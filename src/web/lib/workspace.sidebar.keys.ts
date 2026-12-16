// Global shortcuts of the projects sidebar: ⌘P (Ctrl+P) finds a project, ⌘⇧\ collapses the pane (⌘\ alone is the app
// sidebar's, see shell.routes.ts), ⌘1–9 jumps to the Nth
// visible project (where the browser lets the page have it, as in the app), and with focus in the sidebar or on the page
// body ⌥1–9 jumps and ⌥N opens the next chat that needs you and ⌥H folds or opens the chats panel and ⌥L makes the chats column beside the collapsed projects strip compact or wide again. ⌥ combinations type characters on a Mac (German [ ] | { },
// UK £, dead keys), so they are never taken from a text field, from elsewhere on the page or while composing.

export type SidebarKey = { kind: "find" } | { kind: "collapse" } | { kind: "jump"; n: number } | { kind: "next-needs" } | { kind: "chats" } | { kind: "rail" };
type KeyLike = Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "isComposing">;
/** Where the key was pressed: in a text field (input, textarea, select, contenteditable), and in the sidebar or on the body. */
export interface KeyPlace { editable: boolean; inSidebar: boolean }

/** Marks the sidebar's root element, so `placeOf` can tell a key pressed there. */
export const SIDEBAR_ATTR = "data-workspace-sidebar";

type TargetLike = { tagName?: string; isContentEditable?: boolean; closest?: (sel: string) => unknown } | null;
/** The place of a keydown target; `body` is the document body. */
export function placeOf(t: TargetLike, body: unknown): KeyPlace {
  const editable = !!t && (t.isContentEditable === true || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName ?? ""));
  return { editable, inSidebar: !t || t === body || !!t.closest?.(`[${SIDEBAR_ATTR}]`) };
}

/** The sidebar action for a keydown, or null. `e.code` is used for digits and N: ⌥ changes `e.key` on a Mac (⌥1 types ¡). */
export function sidebarKey(e: KeyLike, place: KeyPlace): SidebarKey | null {
  if (e.isComposing) return null;
  const mod = e.metaKey || e.ctrlKey;
  // `code`: with Shift, `key` reads "|" on most layouts.
  if (mod && e.shiftKey && !e.altKey && e.code === "Backslash") return { kind: "collapse" };
  if (e.shiftKey) return null;
  const digit = /^Digit([1-9])$/.exec(e.code);
  if (mod && !e.altKey) {
    if (e.key.toLowerCase() === "p") return { kind: "find" };
    return digit ? { kind: "jump", n: Number(digit[1]) } : null;
  }
  if (!e.altKey || mod || place.editable || !place.inSidebar) return null;
  if (digit) return { kind: "jump", n: Number(digit[1]) };
  return e.code === "KeyN" ? { kind: "next-needs" } : e.code === "KeyH" ? { kind: "chats" } : e.code === "KeyL" ? { kind: "rail" } : null;
}
