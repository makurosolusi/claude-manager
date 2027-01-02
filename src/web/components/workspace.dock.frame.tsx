import { useRef, type RefObject } from "react";
import { DockResizeHandle, useDockWidth } from "@/components/dock.resize.tsx";
import type { DockData, DockFocus } from "@/components/workspace.dock.tsx";
import { lazyPage } from "@/lib/lazy.page.tsx";
import { CHAT_MIN_PX, DOCK_ID } from "@/lib/workspace.layout.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ overview: "Overview" }, { overview: "Overview" });

/** The dock's cards, downloaded right after the page starts (workspace.page.tsx). Nothing else may import their code at the first load. */
export const LazyDockCards = lazyPage("DockCards", () => import("@/components/workspace.dock.tsx").then((m) => m.DockCards), { quiet: true });

/**
 * The chat's dock: a column of cards for what crowded the top bar and the bottom strip. `docked` makes it the `aside` in the gutter
 * beside the chat (340 px, or the width the owner dragged its left edge to); otherwise it is the plain body of the drawer.
 * Both carry the id the status line and the Overview button control. The column has its place and width before its cards are there.
 */
export function ChatDock({ docked, focus, onFocused, ...data }: DockData & DockFocus & { docked: boolean }) {
  const size = useDockWidth();
  const box = useRef<HTMLElement>(null);
  const cards = <LazyDockCards {...data} docked={docked} box={box} focus={focus} onFocused={onFocused} />;
  if (!docked) return <div ref={box as RefObject<HTMLDivElement>} id={DOCK_ID} className="flex flex-col gap-3 p-4">{cards}</div>;
  return (
    <div style={{ width: size.width, maxWidth: `calc(100% - ${CHAT_MIN_PX}px)` }} className="relative flex min-h-0 flex-none">
      <aside ref={box} id={DOCK_ID} aria-label={SAY().overview} className="flex min-h-0 w-full min-w-0 flex-col gap-3 overflow-y-auto border-l p-3">{cards}</aside>
      <DockResizeHandle width={size.width} onChange={size.set} onReset={size.reset} />
    </div>
  );
}
