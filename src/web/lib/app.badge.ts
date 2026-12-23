import { useEffect } from "react";
import { useNeeds } from "./needs.store.ts";

// The number of things that wait, on the icon of the installed app.

type BadgeNav = { setAppBadge?: (n: number) => Promise<void>; clearAppBadge?: () => Promise<void> };

/** Puts `count` on the installed app's icon, or takes it off at zero. Nothing where the browser has no such number. */
export async function showBadge(count: number, nav: BadgeNav = navigator as BadgeNav): Promise<void> {
  try {
    await (count > 0 ? nav.setAppBadge?.(count) : nav.clearAppBadge?.());
  } catch (e) {
    console.warn(`the number on the app icon (${count}) was not set: ${(e as Error).message}`); // iOS wants the notification permission first
  }
}

/** Mount once at the app root. The number shown is the one of the "Needs you" list; before the first read the old one stays. */
export function useAppBadge(): void {
  const { view, count } = useNeeds();
  const known = view !== null;
  useEffect(() => { if (known) void showBadge(count); }, [known, count]);
}
