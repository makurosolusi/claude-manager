// Global shortcuts of the projects sidebar: ⌘P (Ctrl+P) finds a project, ⌘\ collapses the pane, ⌥1–9 (or ⌘1–9 where the
// browser lets the page have it, as in the app) jumps to the Nth visible project, ⌥N opens the next chat that needs you.

export type SidebarKey = { kind: "find" } | { kind: "collapse" } | { kind: "jump"; n: number } | { kind: "next-needs" };
type KeyLike = Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">;

/** The sidebar action for a keydown, or null. `e.code` is used for digits and N: ⌥ changes `e.key` on a Mac (⌥1 types ¡). */
export function sidebarKey(e: KeyLike): SidebarKey | null {
  const mod = e.metaKey || e.ctrlKey;
  if (e.shiftKey) return null;
  if (mod && !e.altKey && e.key.toLowerCase() === "p") return { kind: "find" };
  if (mod && !e.altKey && e.key === "\\") return { kind: "collapse" };
  const digit = /^Digit([1-9])$/.exec(e.code);
  if (digit && (e.altKey !== mod)) return { kind: "jump", n: Number(digit[1]) };
  if (e.altKey && !mod && e.code === "KeyN") return { kind: "next-needs" };
  return null;
}
