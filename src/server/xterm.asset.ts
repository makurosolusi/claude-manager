// The one xterm.js constant, node-free so the web bundle can import it too (the file embedding lives in assets.xterm.ts).
import pkg from "@xterm/xterm/package.json" with { type: "json" };

/** The installed `@xterm/xterm` version; the query below busts the one-year cache on an upgrade. */
export const XTERM_VERSION: string = pkg.version;
export const XTERM_PATH = "/assets/xterm.mjs";
export const XTERM_URL = `${XTERM_PATH}?v=${XTERM_VERSION}`;
