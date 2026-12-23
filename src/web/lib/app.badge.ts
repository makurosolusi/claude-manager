import { useEffect } from "react";
import { useNeeds } from "./needs.store.ts";

// The app on a phone's home screen: the number of things that wait on its icon, and the icon itself for iPhones, which take no SVG.

type BadgeNav = { setAppBadge?: (n: number) => Promise<void>; clearAppBadge?: () => Promise<void> };

/** Puts `count` on the installed app's icon, or takes it off at zero. Nothing where the browser has no such number. */
export async function showBadge(count: number, nav: BadgeNav = navigator as BadgeNav): Promise<void> {
  try {
    await (count > 0 ? nav.setAppBadge?.(count) : nav.clearAppBadge?.());
  } catch (e) {
    console.warn(`the number on the app icon (${count}) was not set: ${(e as Error).message}`); // iOS wants the notification permission first
  }
}

const APP_ICON = "/app-icon.svg";
/** The size iOS asks for. */
const TOUCH_ICON_PX = 180;

/** Draws the app icon as the PNG an iPhone puts on its home screen. */
function addTouchIcon(): void {
  const img = new Image();
  img.onload = () => {
    const canvas = Object.assign(document.createElement("canvas"), { width: TOUCH_ICON_PX, height: TOUCH_ICON_PX });
    canvas.getContext("2d")?.drawImage(img, 0, 0, TOUCH_ICON_PX, TOUCH_ICON_PX);
    document.head.append(Object.assign(document.createElement("link"), { rel: "apple-touch-icon", href: canvas.toDataURL("image/png") }));
  };
  img.src = APP_ICON;
}

/** Mount once at the app root. The number shown is the one of the "Needs you" list; before the first read the old one stays. */
export function useAppIcon(): void {
  const { view, count } = useNeeds();
  const known = view !== null;
  useEffect(() => { if (known) void showBadge(count); }, [known, count]);
  useEffect(addTouchIcon, []);
}
