import indexHtml from "../console/index.html" with { type: "text" };
import appJs from "../console/dist/app.js" with { type: "text" };
import appCss from "../console/dist/app.css" with { type: "text" };

/** The console's Content-Security-Policy: everything from this origin only, no inline script or style, no framing. */
export const CONSOLE_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const ASSETS = {
  // bun-types types every `*.html` import as an HTMLBundle; with `type: "text"` it is the file's text.
  html: { body: indexHtml as unknown as string, type: "text/html; charset=utf-8" },
  js: { body: appJs, type: "text/javascript; charset=utf-8" },
  css: { body: appCss, type: "text/css; charset=utf-8" },
} as const;

/** One of the console's three files (text imports, so they live inside the compiled binary), with the security headers. */
export function consoleAsset(kind: keyof typeof ASSETS): Response {
  const a = ASSETS[kind];
  return new Response(a.body, {
    headers: { "content-type": a.type, "cache-control": "no-store", "content-security-policy": CONSOLE_CSP, "referrer-policy": "no-referrer", "x-content-type-options": "nosniff" },
  });
}
