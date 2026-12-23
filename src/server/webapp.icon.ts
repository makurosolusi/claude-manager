import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BotFace } from "../web/bots/index.ts";
import { MANAGER_HEAD, TAB_BG } from "./favicon.ts";

/** The icon's box; the face stays inside the middle 80% that every phone keeps when it cuts the icon to its own shape. */
const BOX = 64;
const FACE = 44;

/** The manager bot on a full square: phones round the corners themselves. scripts/app.icons.ts draws the PNGs from it. */
export const APP_ICON_SVG = renderToStaticMarkup(createElement(BotFace, { id: "manager", color: MANAGER_HEAD, size: FACE }))
  .replace("<svg ", `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 ${BOX} ${BOX}"><rect width="${BOX}" height="${BOX}" fill="${TAB_BG}"/><svg x="${(BOX - FACE) / 2}" y="${(BOX - FACE) / 2}" `)
  .concat("</svg>");
