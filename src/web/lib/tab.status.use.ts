import { useEffect, useMemo, useRef, useState } from "react";
import { useHashRoute } from "./hash.route.ts";
import { isAppWindow, pageTitle } from "./install.app.ts";
import { useLang } from "./lang.use.ts";
import { useManagerRows } from "./managers.list.store.ts";
import { useNeeds } from "./needs.store.ts";
import { applyTabStatus, domTabEnv, LOGO_URL, restoreTab, type TabEnv } from "./tab.status.apply.ts";
import { tabState, tabStatus } from "./tab.status.ts";
import { useUnreadMessages, useWaitingMessages } from "./use.nav.live.ts";

const REDUCED_QUERY = "(prefers-reduced-motion: reduce)";

/** Follows the OS reduced-motion setting, including changes while the page is open. */
function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => window.matchMedia(REDUCED_QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia(REDUCED_QUERY);
    const on = () => setReduced(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return reduced;
}

/**
 * Mount once at the app root: keeps the tab title and favicon in step with the live agent state, and restores both on unmount. Its
 * `useNeeds()` also keeps the one "Needs you" list (and `onWork`) alive on every page.
 */
export function useTabStatus(): void {
  const needs = useNeeds();
  const rows = useManagerRows();
  useWaitingMessages(); // keeps the counts of the messages read
  const unread = useUnreadMessages();
  const next = useMemo(() => tabStatus(tabState(needs, rows ?? [], unread)), [needs, rows, unread]);
  // Keyed on primitives: a poll that changes nothing must not restart the animation.
  const status = useMemo(() => next, [next.mode, next.count, next.severity, next.unread]);// eslint-disable-line react-hooks/exhaustive-deps -- value-keyed on purpose
  const reduced = useReducedMotion();
  const [logoReady, setLogoReady] = useState(false);
  const env = useRef<TabEnv | null>(null);

  useEffect(() => {
    const img = new Image();
    img.onload = () => setLogoReady(true);
    img.src = LOGO_URL;
    // The base title is read here, when the app mounts, not at module load.
    const e = domTabEnv(document.title, () => (img.complete && img.naturalWidth > 0 ? img : null));
    env.current = e;
    return () => { env.current = null; restoreTab(e); };
  }, []);

  // An app window has no tabs beside it: its title is the chat on screen. A tab keeps the app's name. Desktop has its own in both.
  const route = useHashRoute();
  const name = pageTitle(route, rows ?? [], isAppWindow());
  // The title is words: the server's language can arrive after the counts, so a change of language writes it again.
  const lang = useLang();
  useEffect(() => {
    const e = env.current;
    return e ? applyTabStatus(status, reduced, name ? { ...e, base: name } : e) : undefined;
  }, [status, reduced, logoReady, name, lang]);
}
