import { useEffect, useState } from "react";
import { Modal } from "@/components/managers.dialog.tsx";
import { nativeLayerOpen } from "@/lib/escape.ts";
import { isAppWindow } from "@/lib/install.app.ts";
import { isHelpKey, keysOf, MORE_SHORTCUTS, topShortcuts, type Shortcut } from "@/lib/shortcuts.ts";

/** Window event: open the sheet (the quick search's row). */
const SHORTCUTS_EVENT = "cm:shortcuts";
export const openShortcuts = (): void => void window.dispatchEvent(new Event(SHORTCUTS_EVENT));

function Rows({ items, mac }: { items: readonly Shortcut[]; mac: boolean }) {
  return (
    <dl className="flex flex-col">
      {items.map((s) => (
        <div key={s.what} className="flex min-h-9 items-center justify-between gap-4 border-b py-1 last:border-b-0">
          <dt className="text-sm">{s.what}</dt>
          <dd className="flex flex-none items-center gap-1">{keysOf(s, mac).map((k) => <kbd key={k} className="inline-flex min-w-6 items-center justify-center rounded-sm border bg-muted px-1.5 py-0.5 font-sans text-xs">{k}</kbd>)}</dd>
        </div>
      ))}
    </dl>
  );
}

/** The list itself: the ten most useful, and the rest behind one button. */
export function ShortcutsList({ mac, all, onAll, app = isAppWindow() }: { mac: boolean; all: boolean; onAll: () => void; app?: boolean }) {
  const top = topShortcuts(app);
  return (
    <>
      <Rows items={all ? [...top, ...MORE_SHORTCUTS] : top} mac={mac} />
      {!all && <button type="button" onClick={onAll} className="focus-ring min-h-8 self-start rounded-sm text-sm underline underline-offset-2 max-sm:min-h-11">Show all shortcuts</button>}
    </>
  );
}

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
