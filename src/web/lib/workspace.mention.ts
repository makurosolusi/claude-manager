// Project files and folders dragged from the Files panel into the chat: the drag payload, the chips it becomes, and the
// `@path` text they are sent as (the same text the "Mention in chat" action types into the box).
import { words } from "../../lang/lang.ts";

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

const SAY = words(
  {
    notPath: "it is not a path", root: "it is the project folder itself", control: "it has a control character or line break", quote: "it has a double quote",
    absolute: "it is an absolute path", home: "it points into the home folder", segment: "it has an empty, . or .. segment", slash: "it ends in a slash",
    over: (max: number, over: number) => `A message can mention up to ${max} files and folders; ${over} more ${over === 1 ? "was" : "were"} not added.`,
    refused: (n: number, why: string) => `${n} ${n === 1 ? "path" : "paths"} can't be mentioned: ${why}.`,
  },
  {
    notPath: "itu bukan path", root: "itu folder proyek itu sendiri", control: "ada karakter kontrol atau baris baru", quote: "ada tanda kutip ganda",
    absolute: "itu path absolut", home: "mengarah ke folder home", segment: "ada bagian kosong, . atau ..", slash: "diakhiri garis miring",
    over: (max, over) => `Satu pesan paling banyak menyebut ${max} file dan folder; ${over} lainnya tidak ditambahkan.`,
    refused: (n, why) => `${n} path tidak bisa disebut: ${why}.`,
  },
);

/**
 * Why `path` can't be mentioned ("it has a double quote"), or null when it can. The same lexical rules as the Files API's
 * confine() (src/server/workspace.path.ts), which cannot run in the browser: no absolute or home (`~`, `~/…`) path, no `..`
 * segment. Also refused: control characters and line breaks (they would put lines of their own into the prompt) and `"`
 * (Claude Code's quoted `@"a b"` form has no escape for it). Trailing slashes are ignored; "" (the project root) is refused.
 */
export function pathProblem(path: unknown): string | null {
  const t = SAY();
  if (typeof path !== "string") return t.notPath;
  const p = path.replace(/\/+$/, "");
  if (!p) return t.root;
  if (/[\u0000-\u001f\u007f]/.test(p)) return t.control;
  if (p.includes('"')) return t.quote;
  if (p.startsWith("/") || p.startsWith("\\") || /^[a-zA-Z]:/.test(p)) return t.absolute;
  if (p === "~" || p.startsWith("~/") || p.startsWith("~\\")) return t.home;
  return p.split(/[\\/]/).some((s) => s === "" || s === "." || s === "..") ? t.segment : null;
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
    const why = pathProblem(m.path) ?? (projectPath(m.path) === m.path ? null : SAY().slash);
    if (why) { refused.push(why); continue; }
    if (seen.has(m.path)) continue;
    if (items.length >= max) { over++; continue; }
    seen.add(m.path);
    items.push(m);
  }
  const notes = [
    over ? SAY().over(max, over) : "",
    refused.length ? SAY().refused(refused.length, [...new Set(refused)].join("; ")) : "",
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

/** A piece of sent text: plain text, one `@path` mention, or one manager's `@name@project.device`. */
export type MentionSegment = { kind: "text"; text: string } | { kind: "mention"; path: string; dir: boolean } | { kind: "manager"; address: string };

/** A manager's call address: never a file, though its last part has a dot. */
const ADDRESS_RE = /^[\p{L}\p{N}_-]+@[\p{L}\p{N}_-]+\.[\p{L}\p{N}_-]+$/u;

/** `@"a b"` or `@path` at the start or after a space. */
const MENTION_RE = /(^|\s)@(?:"([^"\n]+)"|([^\s"]+))/g;
const PUNCT = ".,;:!?)]";

/** A bare `@token` split into the path and the sentence punctuation after it ("see @a.ts, then"); a loop, not a regex. */
function splitTail(token: string): { raw: string; tail: string } {
  let k = token.length;
  while (k > 0 && PUNCT.includes(token[k - 1]!)) k--;
  return { raw: token.slice(0, k), tail: token.slice(k) };
}

/** A bare token that reads as a file without checking: it ends in "/" (a folder) or its name has a dot. */
const looksLikeFile = (raw: string) => raw.endsWith("/") || (raw.split("/").pop() ?? "").includes(".");

interface Found { start: number; end: number; path: string; dir: boolean; sure: boolean; address?: true }

/** Every `@path` of a text with its place: quoted ones and ones that look like files are `sure`, the rest need a check. */
function scan(text: string): Found[] {
  const out: Found[] = [];
  for (const m of text.matchAll(MENTION_RE)) {
    const { raw, tail } = m[2] !== undefined ? { raw: m[2], tail: "" } : splitTail(m[3]!);
    const path = projectPath(raw);
    if (!path) continue;
    const at = { start: m.index + m[1]!.length, end: m.index + m[0].length - tail.length, path, dir: raw.endsWith("/") };
    out.push(m[2] === undefined && ADDRESS_RE.test(raw) ? { ...at, sure: true, address: true } : { ...at, sure: m[2] !== undefined || looksLikeFile(raw) });
  }
  return out;
}

/** Bare `@name` paths of a text that are chips only if they exist (Makefile, `@scope/pkg`): the ones to look up. */
export const mentionCandidates = (text: string): string[] => scan(text).filter((x) => !x.sure).map((x) => x.path);

/**
 * Sent text cut into text and the `@path` mentions it holds, so they show as file chips. A quoted path, a folder or a name with
 * a dot is a chip; a bare name without one (Makefile, `@scope/pkg`, `@coder`) only when `known` says the path exists.
 */
export function mentionSegments(text: string, known?: (path: string) => boolean): MentionSegment[] {
  const out: MentionSegment[] = [];
  let at = 0;
  for (const x of scan(text)) {
    if (!x.sure && !known?.(x.path)) continue;
    if (x.start > at) out.push({ kind: "text", text: text.slice(at, x.start) });
    out.push(x.address ? { kind: "manager", address: x.path } : { kind: "mention", path: x.path, dir: x.dir });
    at = x.end;
  }
  if (at < text.length) out.push({ kind: "text", text: text.slice(at) });
  return out;
}
