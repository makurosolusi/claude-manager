import { Activity, ListChecks } from "lucide-react";
import { HEADER_MENU_SLOT_ID, HeaderSlot, IconButton, MENU_ITEM, closeMenu } from "@/components/workspace.header.tsx";
import { DOCK_ID, type useChatDock } from "@/lib/workspace.layout.ts";

/** What an active chat adds to the page header: the activity toggle (a dot while it works) and "Open Work board" in the ⋯ menu. */
export function ActiveHeaderActions({ dock, live }: { dock: ReturnType<typeof useChatDock>; live: boolean }) {
  return (
    <>
      <HeaderSlot>
        <IconButton label={dock.open ? "Hide activity" : "Show activity"} className="relative" aria-pressed={dock.open} aria-controls={DOCK_ID} aria-haspopup={dock.docked ? undefined : "dialog"} onClick={dock.toggle}>
          <Activity aria-hidden className="size-4" />
          {live && <span aria-hidden className="absolute top-1.5 right-1.5 size-2 rounded-full border border-background bg-tone-info-fg motion-safe:animate-pulse" />}
        </IconButton>
      </HeaderSlot>
      <HeaderSlot target={HEADER_MENU_SLOT_ID}>
        <button type="button" role="menuitem" className={MENU_ITEM} onClick={(e) => closeMenu(e, dock.openBoard)}><ListChecks aria-hidden className="size-4 text-muted-foreground" />Open Work board</button>
      </HeaderSlot>
    </>
  );
}
