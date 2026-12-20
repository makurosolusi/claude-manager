import { useEffect, useRef } from "react";
import type { SyncMeta } from "../../server/dashboard.types.ts";
import { NavGroups, navTick, SearchRow, SettingsLink } from "@/components/shell.sidebar.tsx";
import { SidebarFooter } from "@/components/shell.sidebar.footer.tsx";
import { BotFace } from "@/bots/index.ts";
import { SHELL_ICON } from "@/lib/icon.map.ts";
import type { Range } from "@/lib/range.ts";

interface Props { open: boolean; onClose: () => void; path: string; range: Range; meta: SyncMeta | undefined; onSearch: () => void }

/** Window event that opens the menu drawer: the Workspace rail's Menu button sends it (the Workspace has no top bar). */
export const SHELL_MENU_EVENT = "shell:menu";

/** Viewport (Tailwind `lg`) where the sidebar replaces the drawer. */
export const DRAWER_WIDE = "(min-width: 1024px)";

/** Media-query change handler: closes the drawer once the viewport is wide. */
export const closeWhenWide = (close: () => void) => (e: { matches: boolean }): void => { if (e.matches) close(); };

/**
 * Phone and tablet menu on a native `<dialog>`: closes on the backdrop, the X, Esc and any hash navigation. The browser returns focus to the
 * menu button on close. Children mount only while open, so the nav's ids and badge subscription are not duplicated behind the sidebar.
 * It also closes when the window widens to lg, where the sidebar takes over.
 */
export function Drawer({ open, onClose, path, range, meta, onSearch }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    else if (!open && d.open) d.close();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    addEventListener("hashchange", onClose);
    return () => removeEventListener("hashchange", onClose);
  }, [open, onClose]);
  useEffect(() => {
    if (!open) return;
    const mq = matchMedia(DRAWER_WIDE);
    const onChange = closeWhenWide(onClose);
    onChange(mq);
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [open, onClose]);
  return (
    <dialog
      ref={ref}
      aria-label="Menu"
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
      className="m-0 mr-auto h-dvh max-h-none w-72 max-w-[calc(100vw-3rem)] overflow-hidden border-r bg-background p-0 text-foreground backdrop:bg-black/50 motion-safe:transition-transform motion-safe:duration-200 motion-safe:starting:open:-translate-x-full"
    >
      {open && (
        <div className="flex h-full flex-col overflow-hidden">
          <div className="flex h-12 shrink-0 items-center justify-between border-b pr-1 pl-5">
            <span className="flex items-center gap-2">
              <BotFace id="manager" size={20} title="claude-manager" />
              <span className="font-mono text-[13px] font-semibold">claude-manager</span>
            </span>
            <button type="button" aria-label="Close menu" onClick={onClose} className="inline-flex size-11 items-center justify-center rounded-md text-muted-foreground outline-hidden hover:text-foreground focus-visible:outline-2 focus-visible:outline-solid focus-visible:outline-ring">
              <SHELL_ICON.close aria-hidden className="size-4" />
            </button>
          </div>
          <SearchRow tall onSearch={() => { onClose(); onSearch(); }} />
          <NavGroups path={path} range={range} tall tick={navTick(meta)} />
          <SidebarFooter meta={meta} tall><SettingsLink path={path} range={range} tall /></SidebarFooter>
        </div>
      )}
    </dialog>
  );
}
