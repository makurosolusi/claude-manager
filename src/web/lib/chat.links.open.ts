import { hashHref } from "./hash.route.ts";
import { call, whyOf } from "./managers.client.ts";

/** The browser profile chat links open in; the Browser page creates it on first use. */
export const LINK_PROFILE = "chat-links";
const SESSIONS = "/api/browser/sessions";

/** A request made through the dashboard's API (injectable for tests). */
export type PostSession = (profile: string, url: string) => Promise<{ session: { id: string } }>;

const postSession: PostSession = (profile, url) => call("POST", SESSIONS, { profile, url });

/** Opens `url` in a claude-manager browser session (the one the Browser page lists); resolves to the Browser page link of that session, or a reason it did not open. */
export async function openInManagerBrowser(url: string, post: PostSession = postSession): Promise<{ ok: true; href: string } | { ok: false; why: string }> {
  try {
    const { session } = await post(LINK_PROFILE, url);
    return { ok: true, href: hashHref("/browser", { session: session.id }) };
  } catch (e) {
    return { ok: false, why: whyOf(e) };
  }
}

/** True when a click should leave the menu out and go straight to the default browser (Ctrl or Cmd held). */
export const goesDirect = (e: { ctrlKey: boolean; metaKey: boolean }): boolean => e.ctrlKey || e.metaKey;
