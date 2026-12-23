import { useCallback, useEffect, useState } from "react";
import { setPopOut } from "@/lib/conversation.app.ts";
import { words } from "../../lang/lang.ts";

const SAY = words({ title: "Companion" }, { title: "Pendamping" });

// The companion's pop-out (T-857): a Document Picture-in-Picture window that stays on top of other apps. Only the companion is drawn
// there (createPortal into its body); the mic, the audio and the conversation stay in this tab. While it is open a hidden tab does not
// end the conversation (conversation.app.ts `popOut`). Browsers without the API get no pop-out button.

interface DocumentPip { requestWindow(options?: { width?: number; height?: number }): Promise<Window>; window: Window | null }
type PipHost = { documentPictureInPicture?: DocumentPip };

/** The pop-out window's first size. */
export const PIP_SIZE = { width: 280, height: 320 };

/** The browser offers Document Picture-in-Picture. */
export const pipSupported = (w: unknown = typeof window === "undefined" ? undefined : window): boolean =>
  !!w && typeof (w as PipHost).documentPictureInPicture?.requestWindow === "function";

/** Copies this page's styles into the pop-out so the companion looks the same there. */
export function copyStyles(from: Document, to: Document): void {
  for (const sheet of [...from.styleSheets]) {
    let css = "";
    try {
      css = [...sheet.cssRules].map((r) => r.cssText).join("\n");
    } catch (err) { // a sheet from another origin hides its rules: link it instead
      if (!sheet.href) { console.warn(`companion: a stylesheet could not be copied to the pop-out: ${(err as Error)?.message ?? String(err)}`); continue; }
    }
    if (css) { const s = to.createElement("style"); s.textContent = css; to.head.append(s); continue; }
    if (sheet.href) { const l = to.createElement("link"); l.rel = "stylesheet"; l.href = sheet.href; to.head.append(l); }
  }
  to.documentElement.className = from.documentElement.className; // the theme (light or dark) class
}

/** The pop-out window (null when closed), and open and close. */
export function useCompanionPip() {
  const [win, setWin] = useState<Window | null>(null);
  const supported = pipSupported();
  useEffect(() => {
    setPopOut(win !== null);
    if (!win) return;
    const gone = () => setWin(null);
    win.addEventListener("pagehide", gone);
    return () => win.removeEventListener("pagehide", gone);
  }, [win]);
  useEffect(() => () => setPopOut(false), []);
  const open = useCallback(async () => {
    const api = (window as PipHost).documentPictureInPicture;
    if (!api) return;
    try {
      const w = await api.requestWindow(PIP_SIZE);
      copyStyles(document, w.document);
      w.document.title = SAY().title;
      setWin(w);
    } catch (err) {
      console.warn(`companion: the pop-out window could not open: ${(err as Error)?.message ?? String(err)}`);
    }
  }, []);
  const close = useCallback(() => { win?.close(); setWin(null); }, [win]);
  return { win, supported, open, close };
}
