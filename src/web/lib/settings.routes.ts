import { useLayoutEffect } from "react";
import { CLAUDE_TABS } from "./claude.params.ts";
import { hashHref, type ParamValue } from "./hash.route.ts";

/** `#/settings` opens the General section; `#/settings/<id>` opens another. */
export const SETTINGS_PATH = "/settings";

/** Sent when a search result is picked that is already the current address, so the page scrolls to it again. */
export const REFOCUS_EVENT = "settings:refocus";

/** Hash link to Settings, or to one of its sections (`?focus=<entryId>` scrolls to an entry). */
export const settingsHref = (section?: string, params: Record<string, ParamValue> = {}): string =>
  hashHref(section ? `${SETTINGS_PATH}/${section}` : SETTINGS_PATH, params);

const moved = (path: string, params: URLSearchParams, drop?: string): string => {
  const p = new URLSearchParams(params);
  if (drop) p.delete(drop);
  return `#${path}${p.size ? `?${p}` : ""}`;
};
const toSection = (section: string, params: URLSearchParams, drop?: string): string => moved(`${SETTINGS_PATH}/${section}`, params, drop);

/** A section's name typed as a page of its own (`#/budget`); `market` and `managers` are real pages, so they are not here. */
const BARE_SECTION = /^\/(budget|protection|models|general|notifications|voice|system|claude-code|shortcuts)$/;

/**
 * Where an old address lives now (mostly in Settings), params kept; null when `path` is not an old address.
 * `#/policy/activity|decisions` go to Logs instead: app.routes.tsx matches them before this.
 */
export function settingsRedirect(path: string, params: URLSearchParams): string | null {
  if (path === "/policy" || path.startsWith("/policy/")) return toSection("protection", params);
  const bare = BARE_SECTION.exec(path)?.[1];
  if (bare) return toSection(bare, params);
  if (path === "/managers/budget") return toSection("budget", params);
  if (path === "/settings/access" || path === "/settings/service") return toSection("system", params);
  if (path === "/claude" || path === "/settings/claude") return toSection("claude-code", params);
  const claudeTab = CLAUDE_TABS.find((t) => path === `/claude/${t.id}`)?.id;
  if (claudeTab) return toSection("claude-code", new URLSearchParams([...params, ["tab", claudeTab]]));
  if (path === "/market" && params.get("tab") === "markets") return toSection("market", params, "tab");
  if (path === "/brain") return moved("/memory", params);
  if (path === "/chat") return moved("/workspace", params);
  return null;
}

/** Replaces an old address with its new one, so Back skips the old entry. */
export function SettingsRedirect({ to }: { to: string }) {
  useLayoutEffect(() => { location.replace(to); }, [to]); // before paint: useHashRoute picks the new address up in the same draw
  return null;
}
