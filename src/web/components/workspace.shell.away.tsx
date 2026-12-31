import type { CSSProperties, DragEvent } from "react";
import { AppWindow } from "lucide-react";
import { EmptyState } from "@/components/empty.state.tsx";
import { MENU_SAY, type Windowed } from "@/components/terminal.menu.tsx";
import type { ToastAction } from "@/components/toaster.tsx";
import { cornerAt, letGoOutside, type Point } from "@/lib/terminal.drag.ts";
import { terminalWindows, useAwayTerminals, type Size } from "@/lib/terminal.window.panel.ts";
import { words } from "../../lang/lang.ts";

// The panel's side of a terminal in a window of its own: what can be done with it, and what its part shows meanwhile.

const SAY = words(
  { blocked: "The browser blocked the window. Allow pop-ups for this page, then try again.", outside: "Let go outside: open it in its own window?", openIt: "Open window" },
  { blocked: "Browser memblokir jendelanya. Izinkan pop-up untuk halaman ini, lalu coba lagi.", outside: "Dilepas di luar: buka di jendela sendiri?", openIt: "Buka jendela" },
);

/** Moving the terminals of `root` to a window and back. `sizeOf`: the part a terminal has now. `off`: a phone, which has no windows. */
export function useShellWindows({ root, off, sizeOf, blocked }: { root: string; off: boolean; sizeOf: (id: string) => Size; blocked: (text: string, action?: ToastAction) => void }) {
  const windows = terminalWindows();
  const away = useAwayTerminals(root);
  const can = windows.works && !off;
  const of = (id: string): Windowed => {
    const at = { root, shell: id };
    return {
      away: away(id),
      canShow: windows.openedHere(at),
      // Called from a click or a key press: the browser opens or raises a window only there.
      open: () => { if (windows.open(at, sizeOf(id)) === "blocked") blocked(SAY().blocked); },
      show: () => void windows.show(at),
      back: () => windows.bringBack(at),
    };
  };
  /** The notice's button: the terminal may have been closed since, and then it has no tab. */
  const again = (id: string, p: Point): ToastAction => ({ label: SAY().openIt, onClick: () => { if (document.getElementById(`shell-tab-${id}`)) openAt(id, p); } });
  /** Opens it where the pointer let it go. In a drop or a press, as `open`. */
  const openAt = (id: string, p: Point) => { if (windows.open({ root, shell: id }, sizeOf(id), cornerAt(p)) === "blocked") blocked(SAY().blocked, again(id, p)); };
  /** The end of a tab's drag: outside this browser window it opens there. That end is no press, so the browser may want one more. */
  const letGo = (id: string, e: DragEvent) => {
    const p = can ? letGoOutside(e, window) : null;
    if (!p) return;
    const mayOpen = away(id) || navigator.userActivation?.isActive !== false; // one that is away already only comes to the front
    if (!mayOpen || windows.open({ root, shell: id }, sizeOf(id), cornerAt(p)) === "blocked") blocked(SAY().outside, again(id, p));
  };
  return { away, can, of, openAt, letGo };
}

/** The place of a terminal that is in a window of its own. */
export function AwayPlace({ of, style, onUse }: { of: Windowed; style: CSSProperties; onUse: () => void }) {
  const t = MENU_SAY();
  const back = { label: t.bringBack, onClick: of.back };
  return (
    <div data-away style={style} onPointerDownCapture={onUse} onFocusCapture={onUse} className="absolute flex items-center justify-center overflow-auto bg-background">
      <EmptyState size="compact" icon={AppWindow} title={t.away} {...(of.canShow ? { action: { label: t.showWindow, onClick: of.show }, secondary: back } : { action: back })} />
    </div>
  );
}
