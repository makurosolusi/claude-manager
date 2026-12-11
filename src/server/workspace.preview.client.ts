// The script every previewed page loads (phase 4 T4): console and error hook, plus the live-reload listener.

export const CLIENT_PATH = "/__cm/preview.js";
export const EVENTS_PATH = "/__cm/events";
const TAG = `<script src="${CLIENT_PATH}"></script>`;

/** `html` with the client script as the first thing in <head> (or at the very start when it has none). */
export function injectClient(html: string): string {
  const head = /<head(\s[^>]*)?>/i.exec(html);
  if (head) return html.slice(0, head.index + head[0].length) + TAG + html.slice(head.index + head[0].length);
  const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
  return doctype ? doctype[0] + TAG + html.slice(doctype[0].length) : TAG + html;
}

// Plain ES5-ish source in a string: it runs in the previewed page, not here. Messages are PreviewMsg {cm:"preview", v:1}.
export const CLIENT_SOURCE = `(function () {
  if (window.__cmPreview) return;
  window.__cmPreview = true;
  var send = function (kind, level, text, source) {
    try {
      var m = { cm: "preview", v: 1, kind: kind, text: String(text).slice(0, 4000) };
      if (level) m.level = level;
      if (source) m.source = source;
      window.parent.postMessage(m, "*");
    } catch (e) {}
  };
  send("nav", undefined, location.href); // a new page starts: the panel clears its console here, so lines printed during load are kept
  var show = function (a) {
    try { return typeof a === "string" ? a : a instanceof Error ? a.stack || a.message : JSON.stringify(a); } catch (e) { return String(a); }
  };
  ["log", "info", "warn", "error"].forEach(function (level) {
    var orig = console[level];
    console[level] = function () {
      send("console", level, Array.prototype.map.call(arguments, show).join(" "));
      return orig.apply(console, arguments);
    };
  });
  window.addEventListener("error", function (e) {
    send("error", "error", e.message, e.filename ? { url: e.filename, line: e.lineno || 0, col: e.colno || 0 } : undefined);
  });
  window.addEventListener("unhandledrejection", function (e) {
    send("error", "error", "Unhandled rejection: " + show(e.reason));
  });
  if (window.EventSource) new EventSource("${EVENTS_PATH}").addEventListener("reload", function () { location.reload(); });
})();
`;
