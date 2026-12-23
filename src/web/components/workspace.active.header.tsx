import { useContext, useEffect, useRef } from "react";
import { ChatHeadContext, NO_CHAT_HEAD } from "@/components/workspace.header.tsx";
import type { useChatDock } from "@/lib/workspace.layout.ts";

/** Tells the page header what an active chat adds: Overview and Open Work board in More, whether it works, and a title when its own says nothing. */
export function ActiveHeaderActions({ dock, live, title }: { dock: ReturnType<typeof useChatDock>; live: boolean; title: string | null }) {
  const tell = useContext(ChatHeadContext);
  const now = useRef(dock);
  now.current = dock;
  const { open, docked } = dock;
  useEffect(() => tell({ live, title, overview: { open, docked, toggle: () => now.current.toggle() }, openBoard: () => now.current.openBoard() }), [tell, live, title, open, docked]);
  useEffect(() => () => tell(NO_CHAT_HEAD), [tell]);
  return null;
}
