import { useEffect, useState } from "react";
import { Modal } from "@/components/managers.dialog.tsx";
import { nativeLayerOpen } from "@/lib/escape.ts";
import { lazyPage } from "@/lib/lazy.page.tsx";
import { settingsHref } from "@/lib/settings.routes.ts";
import { isHelpKey } from "@/lib/shortcuts.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ change: "Change shortcuts" }, { change: "Ganti shortcut" });

const ShortcutsList = lazyPage("ShortcutsList", () => import("@/components/shortcuts.list.tsx").then((m) => m.ShortcutsList));

/** Window event: open the sheet (the quick search's row). */
const SHORTCUTS_EVENT = "cm:shortcuts";
export const openShortcuts = (): void => void window.dispatchEvent(new Event(SHORTCUTS_EVENT));

/** Mounted once on every page: `?` outside a field opens the shortcuts in a native dialog, so Esc closes it first (lib/escape.ts). */
export function ShortcutsSheet({ mac }: { mac: boolean }) {
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  useEffect(() => {
    const show = () => { setAll(false); setOpen(true); };
    const onKey = (e: KeyboardEvent) => { if (isHelpKey(e, e.target instanceof Element ? e.target : null, nativeLayerOpen())) { e.preventDefault(); show(); } };
    document.addEventListener("keydown", onKey);
    window.addEventListener(SHORTCUTS_EVENT, show);
    return () => { document.removeEventListener("keydown", onKey); window.removeEventListener(SHORTCUTS_EVENT, show); };
  }, []);
  return (
    <Modal open={open} title="Shortcuts" onClose={() => setOpen(false)}>
      <ShortcutsList mac={mac} all={all} onAll={() => setAll(true)} />
      <a href={settingsHref("shortcuts")} onClick={() => setOpen(false)} className="focus-ring inline-flex min-h-8 items-center self-start rounded-sm text-sm text-muted-foreground underline underline-offset-2 max-sm:min-h-11">{SAY().change}</a>
    </Modal>
  );
}
