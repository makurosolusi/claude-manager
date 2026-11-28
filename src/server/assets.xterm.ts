// The xterm.js ES module, embedded in the compiled binary (`with { type: "file" }`) and served as a public static asset.
import xtermFile from "../../node_modules/@xterm/xterm/lib/xterm.mjs" with { type: "file" };

export const XTERM_PATH = "/assets/xterm.mjs";
/** Mirrors the `@xterm/xterm` version in package.json; the query busts the one-year cache on an upgrade. */
export const XTERM_URL = `${XTERM_PATH}?v=6.0.0`;
const ONE_YEAR_SECONDS = 31_536_000;

/** The xterm.js module response; the version query is ignored here, it only keys the browser cache. */
export const xtermResponse = () =>
  new Response(Bun.file(xtermFile), {
    headers: { "content-type": "text/javascript", "cache-control": `public, max-age=${ONE_YEAR_SECONDS}, immutable` },
  });
