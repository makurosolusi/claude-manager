import { useCallback, useEffect, useRef, useState } from "react";
import { couldnt } from "./error.copy.ts";
import { call, whyOf } from "./managers.client.ts";
import { SECOND_TICK_MS, useNow } from "./now.ts";
import { forgetDecoders } from "./use.browser.canvas.ts";
import { useBrowserFeed } from "./use.browser.feed.hooks.ts";
import { sessionsOf, type BrowserSession } from "./browser.view.ts";
import { browserAlert, scopedSessions, sessionKeyDir, stepSession, viewedSession } from "./workspace.browser.ts";

/** What the Browser tab's agent view needs: the live feed, this chat's sessions, the one on screen, and follow. */
export function useWorkspaceBrowser(o: { chatId: string | null; /** The agent source is chosen and the panel is open: the feed runs. */ on: boolean; /** The tab is on screen: Alt+[ and Alt+] work. */ keys: boolean }) {
  const { feed, sessions, connected, error, clearError } = useBrowserFeed(undefined, o.on);
  const now = useNow(SECOND_TICK_MS);
  const [follow, setFollow] = useState(true);
  const [picked, setPicked] = useState<string | null>(null);
  const shown = useRef<{ id: string | null; at: number }>({ id: null, at: 0 });
  // The socket pushes the list only when it changes, so a page that joins later is told nothing: read it once.
  const [first, setFirst] = useState<BrowserSession[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const pushed = sessions !== null;
  useEffect(() => {
    if (!o.on || pushed) return;
    let alive = true;
    setFailed(null);
    call<unknown>("GET", "/api/browser/sessions").then(
      (body) => { if (alive) setFirst(sessionsOf(body)); },
      (e: unknown) => { if (alive) setFailed(couldnt("look for agent browsers", whyOf(e))); },
    );
    return () => { alive = false; };
  }, [o.on, pushed, tries]);
  const retry = useCallback(() => setTries((n) => n + 1), []);
  const all = sessions ?? first ?? [];
  const list = scopedSessions(all, o.chatId);
  const id = viewedSession({ sessions: all, chat: o.chatId, follow, picked, current: shown.current.id, switchedAt: shown.current.at, now });
  useEffect(() => { if (shown.current.id !== id) shown.current = { id, at: Date.now() }; });
  // Pictures of sessions that are gone are freed once the list is known.
  useEffect(() => { if (sessions) forgetDecoders(sessions.map((s) => s.id)); }, [sessions]);
  const viewed: BrowserSession | null = list.find((s) => s.id === id) ?? null;
  const pick = useCallback((to: string) => { setPicked(to); setFollow(false); }, []);
  const step = useCallback((dir: 1 | -1) => { const to = stepSession(list, id, dir); if (to) pick(to); }, [list, id, pick]);
  useEffect(() => {
    if (!o.keys) return;
    const onKey = (e: KeyboardEvent) => {
      const dir = sessionKeyDir(e);
      if (!dir) return;
      e.preventDefault();
      step(dir);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [o.keys, step]);
  const end = useCallback((s: BrowserSession) => call("DELETE", `/api/browser/sessions/${encodeURIComponent(s.id)}`), []);
  return { feed, connected, ready: pushed || first !== null, failed, retry, error,clearError, list, viewed, follow, setFollow, pick, step, end, alert: browserAlert(all) };
}
export type WorkspaceBrowser = ReturnType<typeof useWorkspaceBrowser>;
