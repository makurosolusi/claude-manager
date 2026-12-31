// The keys that arrange terminals (table "Keys and words" in docs/plans/terminal-layout-t2598.md). They are active only with
// the focus in the terminal area and sit outside the rebindable table. Ctrl+D is never taken: it ends a shell.
import type { KeyLike } from "@/lib/terminal.keys.ts";
import type { Edge } from "@/lib/terminal.layout.ts";

export type LayoutKey =
  | { kind: "split"; side: Extract<Edge, "right" | "down"> }
  | { kind: "cycle"; by: 1 | -1 }
  | { kind: "window" }
  | { kind: "move" }
  | { kind: "join" };

export function layoutKey(e: KeyLike & { code: string }, mac: boolean): LayoutKey | null {
  if (e.type !== "keydown" || e.isComposing) return null;
  const { code, altKey, ctrlKey, metaKey, shiftKey } = e;
  if (altKey) {
    // `code`, not `key`: Option changes the typed character on a Mac.
    if (!shiftKey || ctrlKey || metaKey) return null;
    return code === "KeyO" ? { kind: "window" } : code === "KeyK" ? { kind: "move" } : code === "KeyX" ? { kind: "join" } : null;
  }
  if (mac ? !metaKey || ctrlKey : !ctrlKey || !shiftKey || metaKey) return null;
  // `code` for the brackets too: with Shift they type "{" and "}".
  if (code === "BracketLeft" || code === "BracketRight") return mac && shiftKey ? null : { kind: "cycle", by: code === "BracketLeft" ? -1 : 1 };
  const letter = e.key.toLowerCase();
  if (letter === "d") return { kind: "split", side: mac && shiftKey ? "down" : "right" };
  return !mac && letter === "e" ? { kind: "split", side: "down" } : null;
}
