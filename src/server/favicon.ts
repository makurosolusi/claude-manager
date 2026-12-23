import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BotFace } from "../web/bots/index.ts";

const CACHE_SECONDS = 86400;
export const MANAGER_HEAD = "#7544cd"; // the kit's --bot-violet (light scheme): a standalone SVG has no bots.css tokens
export const TAB_BG = "#f8fafc"; // light disc so the dark-outlined face reads on light and dark browser tabs

/** The manager bot at tab size (the kit drops fine details below 30px), on a round light background; same render as the UI brand mark. */
const SVG = renderToStaticMarkup(createElement(BotFace, { id: "manager", color: MANAGER_HEAD, size: 16 }))
  .replace("<svg ", `<svg xmlns="http://www.w3.org/2000/svg" `)
  .replace(/(<svg[^>]*>)/, `$1<circle cx="32" cy="32" r="32" fill="${TAB_BG}"/>`);

/** Paths that serve the favicon (.ico is the same SVG; browsers sniff it). */
export const FAVICON_PATHS = ["/favicon.svg", "/favicon.ico"];

/** The favicon response: inline SVG with a one-day cache. */
export const faviconResponse = () =>
  new Response(SVG, { headers: { "content-type": "image/svg+xml", "cache-control": `max-age=${CACHE_SECONDS}` } });
