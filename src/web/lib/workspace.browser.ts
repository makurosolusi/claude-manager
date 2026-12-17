import type { BrowserSession } from "./browser.view.ts";

// The Workspace panel's Browser tab: which source it shows, which agent session it watches, and how often it asks for pictures.

export type BrowserSource = "app" | "agent";
/** localStorage key of the source switch ("My app" / "Agent session"). */
export const SOURCE_KEY = "cm-workspace-browser-source";
/** Frames a second the panel asks for: enough to follow an agent, light on the machine. */
export const PANEL_FPS = 10;
/** After a switch, follow leaves the view alone this long, so two busy sessions of one chat never make it flip back and forth. */
export const FOLLOW_HOLD_MS = 5000;

/** The saved source; "app" (today's Preview) until the owner picks the agent. */
export function readSource(): BrowserSource {
  try { return localStorage.getItem(SOURCE_KEY) === "agent" ? "agent" : "app"; } catch { return "app"; }
}
export function saveSource(s: BrowserSource): void {
  try { localStorage.setItem(SOURCE_KEY, s); } catch { /* storage blocked: the choice holds for this page view */ }
}

/** The sessions the switcher lists: this chat's first (newest first), then the others. */
export function scopedSessions(sessions: readonly BrowserSession[], chat: string | null): BrowserSession[] {
  const mine = (s: BrowserSession) => !!chat && s.chat === chat;
  const byNew = (a: BrowserSession, b: BrowserSession) => b.createdAt - a.createdAt;
  return [...sessions.filter(mine).sort(byNew), ...sessions.filter((s) => !mine(s)).sort(byNew)];
}

/** The session this chat's agent works in now (the newest of the chat), or null when the chat has none. */
export function sessionOfChat(sessions: readonly BrowserSession[], chat: string | null): BrowserSession | null {
  const first = scopedSessions(sessions, chat)[0];
  return first && chat && first.chat === chat ? first : null;
}

/**
 * The session the view shows. Without follow it is the owner's pick (or the first listed one if that is gone). With follow
 * it is this chat's session; a switch inside FOLLOW_HOLD_MS of the last one waits, and a session that vanished is left at once.
 */
export function viewedSession(o: { sessions: readonly BrowserSession[]; chat: string | null; follow: boolean; picked: string | null; current: string | null; switchedAt: number; now: number }): string | null {
  const list = scopedSessions(o.sessions, o.chat);
  const has = (id: string | null) => !!id && list.some((s) => s.id === id);
  if (!o.follow) return has(o.picked) ? o.picked : (list[0]?.id ?? null);
  const want = sessionOfChat(list, o.chat)?.id ?? null;
  if (!want) return has(o.current) ? o.current : (list[0]?.id ?? null);
  if (has(o.current) && want !== o.current && o.now - o.switchedAt < FOLLOW_HOLD_MS) return o.current;
  return want;
}

/** The id after a step through the switcher (`dir` 1 = next, -1 = previous), wrapping; null for an empty list. */
export function stepSession(list: readonly { id: string }[], current: string | null, dir: 1 | -1): string | null {
  if (list.length === 0) return null;
  const at = list.findIndex((s) => s.id === current);
  return list[(at < 0 ? (dir === 1 ? 0 : list.length - 1) : at + dir + list.length) % list.length]!.id;
}

/** True when a session shows a page error or a failed request: the Browser tab gets a marker. */
export const browserAlert = (sessions: readonly Pick<BrowserSession, "anomalies">[]): boolean =>
  sessions.some((s) => s.anomalies?.some((a) => a === "errors" || a === "network"));

/** Alt+[ and Alt+] step through the sessions; the physical key, since Alt changes the typed symbol on a Mac. */
export function sessionKeyDir(e: { altKey: boolean; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; code: string }): 1 | -1 | null {
  if (!e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return null;
  return e.code === "BracketRight" ? 1 : e.code === "BracketLeft" ? -1 : null;
}

/** The hash that opens a session's own window (the Browser page, with Close closing the window). */
export const popOutHash = (id: string): string => `#/browser?session=${encodeURIComponent(id)}&pop=1`;
