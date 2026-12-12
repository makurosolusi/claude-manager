import { useEffect, useMemo, useRef } from "react";
import { needsYou } from "./managers.inbox.ts";
import { useManagerRows } from "./managers.list.store.ts";
import { drawIcon, ICON_SIZE } from "./tab.status.icon.ts";
import { runTab } from "./tab.status.loop.ts";
import { tabState, tabStatus, titleFor } from "./tab.status.ts";
import { useInbox } from "./use.managers.ts";

const REDUCED_QUERY = "(prefers-reduced-motion: reduce)";
/** Served by src/server/favicon.ts; index.html injects the same href. */
const LOGO_URL = "/favicon.svg";

const iconLink = (): HTMLLinkElement | null => document.querySelector<HTMLLinkElement>("link[rel~='icon']");

/** Mount once at the app root: keeps the tab title and favicon in step with the live agent state, and restores both on unmount. */
export function useTabStatus(): void {
  const inbox = useInbox();
  const rows = useManagerRows();
  const status = useMemo(() => {
    const list = rows ?? [];
    return tabStatus(tabState(needsYou(inbox.approvals, inbox.requests, list), list, Date.now()));
  }, [inbox, rows]);
  const logo = useRef<HTMLImageElement | null>(null);
  const base = useRef(document.title);

  useEffect(() => {
    const img = new Image();
    img.src = LOGO_URL;
    logo.current = img;
    const title = base.current;
    return () => {
      document.title = title;
      const link = iconLink();
      if (link) { link.type = "image/svg+xml"; link.href = LOGO_URL; }
    };
  }, []);

  useEffect(() => {
    document.title = titleFor(status, base.current);
    const link = iconLink();
    if (!link) return;
    if (status.mode === "idle") { link.type = "image/svg+xml"; link.href = LOGO_URL; return; }
    const ctx = Object.assign(document.createElement("canvas"), { width: ICON_SIZE, height: ICON_SIZE }).getContext("2d");
    if (!ctx) return;
    const reduced = window.matchMedia(REDUCED_QUERY).matches;
    const img = logo.current;
    return runTab(status.mode, reduced, {
      draw: (n) => {
        drawIcon(ctx, img?.complete && img.naturalWidth > 0 ? img : null, status, n);
        link.type = "image/png";
        link.href = ctx.canvas.toDataURL("image/png");
      },
    });
  }, [status]);
}
