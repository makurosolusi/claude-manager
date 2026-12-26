import { addressOf } from "./browser.view.ts";

// What the Browser page's address bar remembers in this browser: the profile used last and the last few start pages.

export const LAST_PROFILE_KEY = "cm-browser-last-profile";
export const RECENT_URLS_KEY = "cm-browser-recent-urls";
/** Start pages kept. */
export const RECENT_MAX = 5;
/** The profile every install has; the pick when nothing was used before. */
const DEFAULT_PROFILE = "default";

/** A start page as it is kept: scheme, host and path only. A query or fragment may hold a token, so it is never stored. Null for anything that is not an http(s) address. */
export function recentForm(text: string): string | null {
  try {
    const u = new URL(text.trim());
    return u.protocol === "http:" || u.protocol === "https:" ? `${u.origin}${u.pathname === "/" ? "" : u.pathname}` : null;
  } catch {
    return null;
  }
}

/** The list after one more start page: newest first, no repeats, at most RECENT_MAX. An address that cannot be kept leaves it as it was. */
export function withRecent(list: readonly string[], text: string): string[] {
  const typed = addressOf(text);
  const url = "url" in typed ? recentForm(typed.url) : null;
  return url ? [url, ...list.filter((u) => u !== url)].slice(0, RECENT_MAX) : [...list];
}

/** The profile the form starts on: the one used last if it still exists, else "default", else the first. Empty (a new profile) when there are none. */
export function defaultProfile(names: readonly string[], last: string | null): string {
  if (last && names.includes(last)) return last;
  return names.includes(DEFAULT_PROFILE) ? DEFAULT_PROFILE : (names[0] ?? "");
}

const read = (key: string): string | null => {
  try { return localStorage.getItem(key); } catch { return null; }
};

export const readLastProfile = (): string | null => read(LAST_PROFILE_KEY);

export function readRecentUrls(): string[] {
  try {
    const v: unknown = JSON.parse(read(RECENT_URLS_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((u): u is string => typeof u === "string" && recentForm(u) !== null).slice(0, RECENT_MAX) : [];
  } catch {
    return []; // a torn value: start the list again
  }
}

/** Remembers a start: the profile, and the page when there was one. Storage may be blocked; then nothing is kept. */
export function rememberStart(profile: string, url: string): void {
  try {
    localStorage.setItem(LAST_PROFILE_KEY, profile);
    if (url.trim()) localStorage.setItem(RECENT_URLS_KEY, JSON.stringify(withRecent(readRecentUrls(), url)));
  } catch { /* storage blocked: the form just starts fresh next time */ }
}
