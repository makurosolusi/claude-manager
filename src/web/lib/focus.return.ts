import { useLayoutEffect } from "react";

const MESSAGE_BOX_ID = "workspace-composer";

/**
 * While `active`: remembers what had the focus, and gives it back when the window or panel closes and the focus went with it
 * (to the message box when the opener is gone, e.g. a menu item). Focus moved somewhere else on purpose is left there.
 */
export function useReturnFocus(active = true): void {
  useLayoutEffect(() => {
    if (!active) return;
    const opener = document.activeElement as HTMLElement | null;
    return () => queueMicrotask(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      (opener?.isConnected && opener !== document.body ? opener : document.getElementById(MESSAGE_BOX_ID))?.focus();
    });
  }, [active]);
}
