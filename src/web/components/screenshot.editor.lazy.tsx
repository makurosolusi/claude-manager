import { lazyPage } from "@/lib/lazy.page.tsx";

/** The picture editor opens on a click: its code is downloaded right after first paint (lazy.page.tsx). */
export const ScreenshotEditor = lazyPage("ScreenshotEditor", () => import("@/components/screenshot.editor.tsx").then((m) => m.ScreenshotEditor), { quiet: true });
