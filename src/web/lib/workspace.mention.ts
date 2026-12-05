import { mentionText } from "./workspace.panel.ts";

// Project files and folders dragged from the Files panel into the chat: the drag payload, the chips it becomes, and the
// `@path` text they are sent as (the same text the "Mention in chat" action types into the box).

/** Custom drag type of an internal drag: an OS file drag carries "Files" instead, so the two are never confused. */
export const MENTION_MIME = "application/x-cm-mention+json";
/** Most files and folders one message mentions by drop or selection. */
export const MENTION_MAX = 50;
/** DOM id of the chat column (header, messages, composer): the drop zone of a mention drag. */
export const CHAT_COLUMN_ID = "workspace-chat-column";

/** A project-relative file or folder (folders are mentioned whole, never expanded). */
export interface Mention { path: string; kind: "file" | "dir" }

/** True when the drag came from this page's tree or tabs. */
export const isMentionDrag = (types: readonly string[]): boolean => types.includes(MENTION_MIME);
/** True for files dragged in from the OS (upload or attach); never for an internal drag. */
export const isOsFileDrag = (types: readonly string[]): boolean => types.includes("Files") && !isMentionDrag(types);

/**
 * `path` as a project-relative path ("src/a.ts"), or null when it could point outside the project. The same lexical rules as
 * the Files API's confine() (src/server/workspace.path.ts), which cannot run in the browser: no NUL, no absolute or `~` path,
 * no `..` segment. Trailing slashes are dropped; "" (the project root) is refused, there is nothing to mention.
 */
export function projectPath(path: unknown): string | null {
  if (typeof path !== "string") return null;
  const p = path.replace(/\/+$/, "");
  if (!p || p.includes("\0") || p.startsWith("/") || p.startsWith("\\") || p.startsWith("~") || /^[a-zA-Z]:/.test(p)) return null;
  const parts = p.split(/[\\/]/);
  return parts.some((s) => s === "" || s === "." || s === "..") ? null : p;
}

/** Puts `items` on a drag as the internal mention type. */
export function setMentionDrag(dt: DataTransfer, items: readonly Mention[]): void {
  dt.setData(MENTION_MIME, JSON.stringify(items.map(({ path, kind }) => ({ path, kind }))));
  dt.effectAllowed = "copy";
}

/** The mentions a drop carries: anything malformed or outside the project is left out. */
export function readMentionDrag(raw: string): Mention[] {
  let data: unknown;
  try { data = JSON.parse(raw); } catch { return []; } // not our payload (another page used the type): nothing to add
  if (!Array.isArray(data)) return [];
  return data.flatMap((d: { path?: unknown; kind?: unknown }) => {
    const path = projectPath(d?.path);
    return path && (d.kind === "file" || d.kind === "dir") ? [{ path, kind: d.kind }] : [];
  });
}

/** `incoming` added after `current`: duplicates are ignored and the list stops at MENTION_MAX; `notice` says what was left out. */
export function addMentions(current: readonly Mention[], incoming: readonly Mention[], max = MENTION_MAX): { items: Mention[]; notice: string | null } {
  const items = [...current];
  const seen = new Set(items.map((m) => m.path));
  let over = 0;
  for (const m of incoming) {
    if (seen.has(m.path)) continue;
    if (items.length >= max) { over++; continue; }
    seen.add(m.path);
    items.push(m);
  }
  return { items, notice: over ? `A message can mention up to ${max} files and folders; ${over} more ${over === 1 ? "was" : "were"} not added.` : null };
}

/** The message as sent: one `@path` per chip (folders end in "/", as Claude Code's `@dir/`), then the text. */
export const withMentions = (text: string, items: readonly Mention[]): string =>
  items.length ? `${items.map((m) => mentionText(m.kind === "dir" ? `${m.path}/` : m.path)).join("")}${text}` : text;

/** `path` shortened in the middle to `max` characters, keeping the end (the file name) longer than the start. */
export function middleEllipsis(path: string, max = 40): string {
  if (path.length <= max) return path;
  const tail = Math.ceil((max - 1) * 0.6);
  return `${path.slice(0, max - 1 - tail)}…${path.slice(-tail)}`;
}

/** Rows and tabs are draggable only with a fine pointer: on touch, long-press selects instead. */
export const canDragMentions = (): boolean => typeof matchMedia === "function" && matchMedia("(pointer: fine)").matches;
