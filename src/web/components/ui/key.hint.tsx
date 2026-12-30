import { useKeyLabel, type ActionId } from "@/lib/shortcuts.keys.ts";

/** The key cap of an action in a tooltip: the key that works now; nothing when it has none (or `or`, a fixed key that does the
 *  same), hidden on a touch screen. */
export function KeyHint({ id, or }: { id: ActionId | undefined; or?: string }) {
  const key = useKeyLabel(id) || or;
  return key ? <kbd className="font-sans text-muted-foreground [@media(pointer:coarse)]:hidden">{key}</kbd> : null;
}
