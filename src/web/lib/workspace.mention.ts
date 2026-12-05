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

/**
 * Why `path` can't be mentioned ("it has a double quote"), or null when it can. The same lexical rules as the Files API's
 * confine() (src/server/workspace.path.ts), which cannot run in the browser: no absolute or home (`~`, `~/…`) path, no `..`
 * segment. Also refused: control characters and line breaks (they would put lines of their own into the prompt) and `"`
 * (Claude Code's quoted `@"a b"` form has no escape for it). Trailing slashes are ignored; "" (the project root) is refused.
 */
export function pathProblem(path: unknown): string | null {
  if (typeof path !== "string") return "it is not a path";
  const p = path.replace(/\/+$/, "");
  if (!p) return "it is the project folder itself";
  if (/[\u0000-\u001f\u007f]/.test(p)) return "it has a control character or line break";
  if (p.includes('"')) return "it has a double quote";
  if (p.startsWith("/") || p.startsWith("\\") || /^[a-zA-Z]:/.test(p)) return "it is an absolute path";
  if (p === "~" || p.startsWith("~/") || p.startsWith("~\\")) return "it points into the home folder";
  return p.split(/[\\/]/).some((s) => s === "" || s === "." || s === "..") ? "it has an empty, . or .. segment" : null;
}

/** `path` as a project-relative path ("src/a.ts", trailing slashes dropped), or null when pathProblem refuses it. */
export const projectPath = (path: unknown): string | null => (pathProblem(path) === null ? (path as string).replace(/\/+$/, "") : null);

/** The tree rows or editor tab this page is dragging now. A drop is checked against it, so a drag from another page
 *  (which can set any data under our type) never adds a path: the payload is only a list of keys into this. */
let dragging: readonly Mention[] = [];

/** Starts an internal drag of `items` (loaded tree rows or an open tab): the drag carries only their paths, as keys. */
export function setMentionDrag(dt: DataTransfer, items: readonly Mention[]): void {
  dragging = items.filter((m) => projectPath(m.path) === m.path);
  dt.setData(MENTION_MIME, JSON.stringify(dragging.map((m) => m.path)));
  dt.effectAllowed = "copy";
}

/** Ends the internal drag (dragend or drop). */
export const endMentionDrag = (): void => { dragging = []; };

/** The items a drop names: keys of the drag this page started, nothing else (unknown keys, objects and text are ignored). */
export function readMentionDrop(raw: string): Mention[] {
  let keys: unknown;
  try { keys = JSON.parse(raw); } catch { return []; } // not a key list (another page used the type): nothing to add
  if (!Array.isArray(keys)) return [];
  const wanted = new Set(keys.filter((k): k is string => typeof k === "string"));
  return dragging.filter((m) => wanted.has(m.path));
}

/** The text one mention puts in the prompt: `@src/a.ts `, `@docs/ ` for a folder (trailing "/"), `@"my notes.md" ` when the
 *  path has a space (the quoted form Claude Code reads). Null for a path that could leave the project or break out of the quotes. */
export function mentionToken(path: string): string | null {
  const p = projectPath(path);
  if (!p) return null;
  const shown = path.endsWith("/") ? `${p}/` : p;
  return /\s/.test(shown) ? `@"${shown}" ` : `@${shown} `;
}

/** `incoming` added after `current`: duplicates are ignored and the list stops at MENTION_MAX; `notice` says what was left out. */
export function addMentions(current: readonly Mention[], incoming: readonly Mention[], max = MENTION_MAX): { items: Mention[]; notice: string | null } {
  const items = [...current];
  const seen = new Set(items.map((m) => m.path));
  let over = 0;
  const refused: string[] = [];
  for (const m of incoming) {
    const why = pathProblem(m.path) ?? (projectPath(m.path) === m.path ? null : "it ends in a slash");
    if (why) { refused.push(why); continue; }
    if (seen.has(m.path)) continue;
    if (items.length >= max) { over++; continue; }
    seen.add(m.path);
    items.push(m);
  }
  const notes = [
    over ? `A message can mention up to ${max} files and folders; ${over} more ${over === 1 ? "was" : "were"} not added.` : "",
    refused.length ? `${refused.length} ${refused.length === 1 ? "path" : "paths"} can't be mentioned: ${[...new Set(refused)].join("; ")}.` : "",
  ].filter(Boolean);
  return { items, notice: notes.length ? notes.join(" ") : null };
}

/** The state change that adds `incoming` to the chips. `notice` comes from adding to `base` (the chips on screen); `update` is a
 *  pure setState updater that reuses that result when the chips are still `base`, and recomputes when they changed meanwhile. */
export function mentionUpdate(base: readonly Mention[], incoming: readonly Mention[]): { notice: string | null; update: (cur: readonly Mention[]) => Mention[] } {
  const r = addMentions(base, incoming);
  return { notice: r.notice, update: (cur) => (cur === base ? r.items : addMentions(cur, incoming).items) };
}

/** The message as sent: one mention per chip (folders end in "/", as Claude Code's `@dir/`), then the text. */
export const withMentions = (text: string, items: readonly Mention[]): string =>
  `${items.map((m) => mentionToken(m.kind === "dir" ? `${m.path}/` : m.path) ?? "").join("")}${text}`;

/** `path` shortened in the middle to `max` characters, keeping the end (the file name) longer than the start. */
export function middleEllipsis(path: string, max = 40): string {
  if (path.length <= max) return path;
  const tail = Math.ceil((max - 1) * 0.6);
  return `${path.slice(0, max - 1 - tail)}…${path.slice(-tail)}`;
}

/** Rows and tabs are draggable only with a fine pointer: on touch, long-press selects instead. */
export const canDragMentions = (): boolean => typeof matchMedia === "function" && matchMedia("(pointer: fine)").matches;

/** A piece of sent text: plain text, or one `@path` mention. */
export type MentionSegment = { kind: "text"; text: string } | { kind: "mention"; path: string; dir: boolean };

/** `@"a b"` or `@path` at the start or after a space; `@name` without a dot or slash (a person, a bot) is not a path. */
const MENTION_RE = /(^|\s)@(?:"([^"\n]+)"|([^\s"]+))/g;

/** Sent text cut into text and the `@path` mentions it holds (the tokens `mentionToken` writes), so they show as file chips. */
export function mentionSegments(text: string): MentionSegment[] {
  const out: MentionSegment[] = [];
  let at = 0;
  for (const m of text.matchAll(MENTION_RE)) {
    // Sentence punctuation after a bare path ("see @a.ts, then") stays text.
    const tail = m[3] === undefined ? "" : (/[.,;:!?)\]]+$/.exec(m[3])?.[0] ?? "");
    const raw = m[2] ?? m[3]!.slice(0, m[3]!.length - tail.length);
    const path = projectPath(raw);
    if (!path || (m[3] !== undefined && !/[./]/.test(raw))) continue;
    const start = m.index + m[1]!.length;
    if (start > at) out.push({ kind: "text", text: text.slice(at, start) });
    out.push({ kind: "mention", path, dir: raw.endsWith("/") });
    at = m.index + m[0].length - tail.length;
  }
  if (at < text.length) out.push({ kind: "text", text: text.slice(at) });
  return out;
}
