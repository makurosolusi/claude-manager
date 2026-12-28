import { useEffect, useState } from "react";
import { Modal } from "@/components/managers.dialog.tsx";
import { nativeLayerOpen } from "@/lib/escape.ts";
import { lazyPage } from "@/lib/lazy.page.tsx";
import { isHelpKey } from "@/lib/shortcuts.ts";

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
  return <Modal open={open} title="Shortcuts" onClose={() => setOpen(false)}><ShortcutsList mac={mac} all={all} onAll={() => setAll(true)} /></Modal>;
}
