import { useLayoutEffect } from "react";
import { hashHref, type ParamValue } from "./hash.route.ts";

/** `#/settings` opens the General section; `#/settings/<id>` opens another. */
export const SETTINGS_PATH = "/settings";

/** Sent when a search result is picked that is already the current address, so the page scrolls to it again. */
export const REFOCUS_EVENT = "settings:refocus";

/** Hash link to Settings, or to one of its sections (`?focus=<entryId>` scrolls to an entry). */
export const settingsHref = (section?: string, params: Record<string, ParamValue> = {}): string =>
  hashHref(section ? `${SETTINGS_PATH}/${section}` : SETTINGS_PATH, params);

const withParams = (section: string, params: URLSearchParams, drop?: string): string => {
  const p = new URLSearchParams(params);
  if (drop) p.delete(drop);
  return `#${SETTINGS_PATH}/${section}${p.size ? `?${p}` : ""}`;
};

/**
 * Where an old address lives in Settings now, params kept; null when `path` is not an old settings address.
 * `#/policy/activity|decisions` go to Logs instead: app.routes.tsx matches them before this.
 */
export function settingsRedirect(path: string, params: URLSearchParams): string | null {
  if (path === "/policy" || path.startsWith("/policy/")) return withParams("protection", params);
  if (path === "/managers/budget") return withParams("budget", params);
  if (path === "/settings/access" || path === "/settings/service") return withParams("system", params);
  if (path === "/claude")return withParams("claude-code", params);
  if (path === "/market" && params.get("tab") === "markets") return withParams("market", params, "tab");
  return null;
}

/** Replaces an old address with its Settings one, so Back skips the old entry. */
export function SettingsRedirect({ to }: { to: string }) {
  useLayoutEffect(() => { location.replace(to); }, [to]); // before paint: useHashRoute picks the new address up in the same draw
  return null;
}
