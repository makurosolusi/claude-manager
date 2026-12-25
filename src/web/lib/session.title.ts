import { LIVE_SAY } from "../components/live.page.words.ts";

/** Visible length of the id shown for untitled sessions (the Sessions page shows the same). */
export const SHORT_ID_LEN = 8;

/** A session's name as text, the way the Sessions page words it: its title, else "Untitled session" and the short id. */
export function sessionTitle(title: string | null | undefined, id: string): string {
  return title?.trim() || `${LIVE_SAY().untitled} ${id.slice(0, SHORT_ID_LEN)}`;
}
