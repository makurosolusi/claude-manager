import { useKeyLabel, type ActionId } from "@/lib/shortcuts.keys.ts";

/** The key cap of an action in a tooltip: the key that works now; nothing when it has none, hidden on a touch screen. */
export function KeyHint({ id }: { id: ActionId | undefined }) {
  const key = useKeyLabel(id);
  return key ? <kbd className="font-sans text-muted-foreground [@media(pointer:coarse)]:hidden">{key}</kbd> : null;
}
