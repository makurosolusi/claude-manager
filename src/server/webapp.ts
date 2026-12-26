import png192 from "./icons/app-192.png" with { type: "file" };
import png512 from "./icons/app-512.png" with { type: "file" };
import { APP_ICON_SVG } from "./webapp.icon.ts";

// What a phone or computer needs to install the dashboard as an app: the manifest and its icons. No service worker: the page always comes
// from the server, so an unpaired phone still meets the pairing page. The browser keeps only the last view's names and numbers
// (web/lib/view.store.ts).

export const MANIFEST_PATH = "/manifest.webmanifest";
export const APP_ICON_PATH = "/app-icon.svg";
/** Some installers take no SVG; an iPhone uses the smaller one (src/web/index.html). */
const PNGS: Record<string, { size: string; file: string }> = { "/app-icon-192.png": { size: "192x192", file: png192 }, "/app-icon-512.png": { size: "512x512", file: png512 } };
const ICON_CACHE = "max-age=86400";

const ICONS = [...Object.entries(PNGS).map(([src, { size }]) => ({ src, sizes: size, type: "image/png" })), { src: APP_ICON_PATH, sizes: "any", type: "image/svg+xml" }];

/** `start_url` names no chat, so the installed app opens as the dashboard's own address does. */
const MANIFEST = {
  id: "/", name: "claude-manager", short_name: "Manager", start_url: "/", scope: "/", display: "standalone",
  background_color: "#f7f7f7", theme_color: "#f7f7f7",
  // A second start brings the open window to the front; the page itself goes to the place asked for (startInstallApp in web/lib/install.app.ts).
  launch_handler: { client_mode: "focus-existing" },
  // The icon's own menu. "last" is no project, so the page takes the one used last and starts a new chat there instead of the last chat.
  shortcuts: [["New chat", "/#/workspace?root=last"], ["Needs you", "/#/managers/needs-you"], ["Notes", "/#/notes"]].map(([name, url]) => ({ name, url })),
  icons: ICONS.flatMap((icon) => ["any", "maskable"].map((purpose) => ({ ...icon, purpose }))),
};

/** The manifest or an icon; undefined for any other path. */
export function webappResponse(path: string): Response | undefined {
  if (path === MANIFEST_PATH) return new Response(JSON.stringify(MANIFEST), { headers: { "content-type": "application/manifest+json", "cache-control": "no-cache" } });
  if (path === APP_ICON_PATH) return new Response(APP_ICON_SVG, { headers: { "content-type": "image/svg+xml", "cache-control": ICON_CACHE } });
  const png = PNGS[path];
  return png && new Response(Bun.file(png.file), { headers: { "content-type": "image/png", "cache-control": ICON_CACHE } });
}
