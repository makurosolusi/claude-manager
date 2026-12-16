import type { FeedbackRow } from "./items.store.ts";

const ESC: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const esc = (s: unknown): string => String(s).replace(/[&<>"']/g, (c) => ESC[c]!);

/** Read-only list of feedback. Every dynamic value goes through `esc`; no scripts, no links. */
export function renderPage(items: FeedbackRow[]): string {
  const rows = items
    .map(
      (i) => `<tr><td>#${i.id}</td><td>${esc(i.status)}</td><td>${esc(i.kind)}</td><td>${i.count}</td>
<td><details><summary>${esc(i.title)}</summary><pre>${esc(i.body)}</pre>${i.note ? `<p>Note: ${esc(i.note)}</p>` : ""}</details></td>
<td>${esc(i.machine || i.device)} ${esc(i.project)} ${esc(i.cm_version)} ${esc(i.os)}</td><td>${esc(new Date(i.updated_at).toISOString())}</td></tr>`,
    )
    .join("\n");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer"><title>claude-manager feedback</title>
<style>body{font:14px system-ui;margin:1rem}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #8884;padding:.3rem;text-align:left;vertical-align:top}pre{white-space:pre-wrap}</style></head>
<body><h1>claude-manager feedback</h1><table><tr><th>id</th><th>status</th><th>kind</th><th>count</th><th>title</th><th>from</th><th>updated</th></tr>
${rows}</table>${items.length ? "" : "<p>No feedback yet.</p>"}</body></html>`;
}
