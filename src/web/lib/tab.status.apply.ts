import { drawIcon, ICON_SIZE, type Ctx } from "./tab.status.icon.ts";
import { runTab } from "./tab.status.loop.ts";
import { titleFor, type TabStatus } from "./tab.status.ts";

/** Served by src/server/favicon.ts; index.html injects the same href. */
export const LOGO_URL = "/favicon.svg";
const PNG = "image/png";
const SVG = "image/svg+xml";

/** The browser surface the tab status writes to (tests pass a fake). */
export interface TabEnv {
  /** The page title before this feature changed it. */
  base: string;
  setTitle(title: string): void;
  /** Replaces the icon link (Safari ignores a changed href on an existing one). */
  setIcon(href: string, type: string): void;
  /** A fresh 2D canvas context, or null when canvas is unavailable. */
  context(): (Ctx & { canvas: { toDataURL(type: string): string } }) | null;
  /** The decoded logo, or null until it has loaded. */
  logo(): CanvasImageSource | null;
}

/** The real DOM: title, a `<link rel=icon>` swapped as a new element, an offscreen canvas. */
export function domTabEnv(base: string, logo: () => CanvasImageSource | null): TabEnv {
  return {
    base,
    setTitle: (t) => { document.title = t; },
    setIcon: (href, type) => {
      const link = Object.assign(document.createElement("link"), { rel: "icon", type, href });
      const old = document.querySelector("link[rel~='icon']");
      if (old) old.replaceWith(link); else document.head.append(link);
    },
    context: () => Object.assign(document.createElement("canvas"), { width: ICON_SIZE, height: ICON_SIZE }).getContext("2d"),
    logo,
  };
}

/** Puts the plain logo and the base title back. */
export function restoreTab(env: TabEnv): void {
  env.setTitle(env.base);
  env.setIcon(LOGO_URL, SVG);
}

/** Shows `status` in the tab: title now, favicon steady or animated. Any canvas failure falls back to the plain logo. Returns stop. */
export function applyTabStatus(status: TabStatus, reduced: boolean, env: TabEnv): () => void {
  env.setTitle(titleFor(status, env.base));
  const plain = () => env.setIcon(LOGO_URL, SVG);
  const ctx = status.mode === "idle" ? null : env.context();
  if (!ctx) { plain(); return () => {}; }
  return runTab(status.mode, reduced, {
    draw: (n) => {
      drawIcon(ctx, env.logo(), status, n);
      env.setIcon(ctx.canvas.toDataURL(PNG), PNG);
    },
    onError: (e) => {
      console.warn(`tab status icon failed (${status.mode}), using the plain logo: ${e instanceof Error ? e.message : String(e)}`);
      plain();
    },
  });
}
