import type { Item } from "./types.ts";

export const fmtDate = (ms: number | null): string => (ms ? new Date(ms).toISOString().slice(0, 16).replace("T", " ") : "");

/** An item as Markdown, for pasting into a chat or an issue. Plain text only: the reader decides what to render. */
export function toMarkdown(i: Item): string {
  const meta = [`kind: ${i.kind}`, `status: ${i.status}`, `project: ${i.project || "none"}`, `machine: ${i.machine || "unknown"}`, `version: ${i.cmVersion || "unknown"}`, `count: ${i.count}`];
  if (i.labels.length) meta.push(`labels: ${i.labels.join(", ")}`);
  const parts = [`# #${i.id} ${i.title}`, meta.map((m) => `- ${m}`).join("\n"), `Created ${fmtDate(i.createdAt)}, updated ${fmtDate(i.updatedAt)}`];
  if (i.body) parts.push(i.body);
  if (i.note) parts.push(`Note: ${i.note}`);
  return parts.join("\n\n");
}

/** An item as pretty JSON. */
export const toJson = (i: Item): string => JSON.stringify(i, null, 2);

/** Puts text on the clipboard; false when the browser refuses (no secure context, no permission). */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** Starts a browser download of `text` as a file. */
export function download(name: string, text: string, type = "application/x-ndjson"): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}
