import type { CSSProperties } from "react";
import { AppWindow } from "lucide-react";
import { EmptyState } from "@/components/empty.state.tsx";
import { MENU_SAY, type Windowed } from "@/components/terminal.menu.tsx";
import { terminalWindows, useAwayTerminals, type Size } from "@/lib/terminal.window.panel.ts";
import { words } from "../../lang/lang.ts";

// The panel's side of a terminal in a window of its own: what can be done with it, and what its part shows meanwhile.

const SAY = words(
  { blocked: "The browser blocked the window. Allow pop-ups for this page, then try again." },
  { blocked: "Browser memblokir jendelanya. Izinkan pop-up untuk halaman ini, lalu coba lagi." },
);

/** `canShow`: this tab opened the window, so it can bring it to the front. */
type Placed = Windowed & { canShow: boolean };

/** Moving the terminals of `root` to a window and back. `sizeOf`: the part a terminal has now. `off`: a phone, which has no windows. */
export function useShellWindows({ root, off, sizeOf, blocked }: { root: string; off: boolean; sizeOf: (id: string) => Size; blocked: (text: string) => void }) {
  const windows = terminalWindows();
  const away = useAwayTerminals(root);
  const can = windows.works && !off;
  const of = (id: string): Placed => {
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
  return { away, can, of };
}

/** The place of a terminal that is in a window of its own. */
export function AwayPlace({ of, style, onUse }: { of: Placed; style: CSSProperties; onUse: () => void }) {
  const t = MENU_SAY();
  const back = { label: t.bringBack, onClick: of.back };
  return (
    <div data-away style={style} onPointerDownCapture={onUse} onFocusCapture={onUse} className="absolute flex items-center justify-center overflow-auto bg-background">
      <EmptyState size="compact" icon={AppWindow} title={t.away} {...(of.canShow ? { action: { label: t.showWindow, onClick: of.show }, secondary: back } : { action: back })} />
    </div>
  );
}
