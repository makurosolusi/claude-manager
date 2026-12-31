import { chatsStore } from "@/lib/chats.use.ts";
import type { ChatsStore, ChatsView } from "@/lib/chats.store.ts";

export interface ChatsThreadProps {
  view: ChatsView;
  store?: ChatsStore;
  /** Back to the list. */
  onBack?: () => void;
  /** Class of the back arrow, to hide it where the list stands beside. */
  backClass?: string;
  /** Shows the same conversation in the card's large layer; left out where it already is large. */
  onExpand?: () => void;
}

/** The open conversation (`view.thread`), filling the height it gets; nothing while none is open. */
export function ChatsThread({ view, store = chatsStore }: ChatsThreadProps) {
  return view.thread ? <section data-drive="private" onKeyDown={(e) => { if (e.key === "Escape") store.back(); }}>{view.thread.row?.name}</section> : null;
}
