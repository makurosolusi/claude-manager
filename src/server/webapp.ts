import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BotFace } from "../web/bots/index.ts";
import { MANAGER_HEAD, TAB_BG } from "./favicon.ts";

// What a phone needs to put the dashboard on its home screen: the manifest and one icon. No service worker: nothing is kept on the phone, so
// it never shows an old page, and an unpaired phone still meets the pairing page.

export const MANIFEST_PATH = "/manifest.webmanifest";
export const APP_ICON_PATH = "/app-icon.svg";

/** The icon's box; the face stays inside the middle 80% that every phone keeps when it cuts the icon to its own shape. */
const BOX = 64;
const FACE = 44;

/** The manager bot on a full square: phones round the corners themselves. */
const ICON = renderToStaticMarkup(createElement(BotFace, { id: "manager", color: MANAGER_HEAD, size: FACE }))
  .replace("<svg ", `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 ${BOX} ${BOX}"><rect width="${BOX}" height="${BOX}" fill="${TAB_BG}"/><svg x="${(BOX - FACE) / 2}" y="${(BOX - FACE) / 2}" `)
  .concat("</svg>");

/** `start_url` names no chat, so the installed app opens as the dashboard's own address does. */
const MANIFEST = {
  id: "/", name: "claude-manager", short_name: "Manager", start_url: "/", scope: "/", display: "standalone",
  background_color: "#fcfcfc", theme_color: "#fcfcfc",
  // A second start brings the open window to the front; the page itself goes to the place asked for (startInstallApp in web/lib/install.app.ts).
  launch_handler: { client_mode: "focus-existing" },
  // The icon's own menu. "last" is no project, so the page takes the one used last and starts a new chat there instead of the last chat.
  shortcuts: [["New chat", "/#/workspace?root=last"], ["Needs you", "/#/managers/needs-you"], ["Notes", "/#/notes"]].map(([name, url]) => ({ name, url })),
  icons: ["any", "maskable"].map((purpose) => ({ src: APP_ICON_PATH, sizes: "any", type: "image/svg+xml", purpose })),
};

/** The manifest or the icon; undefined for any other path. */
export function webappResponse(path: string): Response | undefined {
  if (path === MANIFEST_PATH) return new Response(JSON.stringify(MANIFEST), { headers: { "content-type": "application/manifest+json", "cache-control": "no-cache" } });
  if (path === APP_ICON_PATH) return new Response(ICON, { headers: { "content-type": "image/svg+xml", "cache-control": "max-age=86400" } });
  return undefined;
}
