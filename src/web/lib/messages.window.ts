// The small windows with a chat app's own web page: one for each app, brought forward again while this page can still reach it.

const SIZE = "popup,width=480,height=720";
/** WhatsApp and Slack cut the reference as they load, so a window opened this shortly ago counts as there: a double click opens one. */
export const SAME_CLICK_MS = 1000;

const windows = new Map<string, { win: Window; at: number }>();

/** Whether this page opened a window for the app before. */
export const wasOpened = (id: string): boolean => windows.has(id);

/** Forgets every window. */
export const forgetWindows = (): void => windows.clear();

/** Call it inside the click, or the browser blocks the window. */
export function showWindow(id: string, web: string, now: number = Date.now()): "opened" | "forward" | "blocked" {
  const last = windows.get(id);
  if (last && !last.win.closed) {
    last.win.focus();
    return "forward";
  }
  if (last && now - last.at < SAME_CLICK_MS) return "forward";
  // Empty first: with "noopener" the browser gives no reference back, and without it the app's page could reach this one.
  const win = window.open("", "", SIZE);
  if (!win) return "blocked";
  win.opener = null;
  win.location.href = web;
  windows.set(id, { win, at: now });
  return "opened";
}
