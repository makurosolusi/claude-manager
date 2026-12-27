// What a chat's manager showed the owner (T-1826): the files its replies name, and the ones he opened from the chat.
import type { ChatMessage } from "./managers.model.ts";
import { heldKey, hold, peek } from "./api.store.ts";
import { splitPaths } from "./chat.paths.ts";
import type { FileInfo } from "./chat.paths.lookup.ts";
import { isResultFile } from "./made.files.ts";
import { heldName } from "./workspace.dock.read.ts";
import { captionBefore, lineWords, MEDIA } from "./picture.words.ts";

export { machineMade, readableName } from "./picture.words.ts";

/** A file named in a reply (or opened by him), as written there; `caption` is the link or alt text around it, or for a picture or recording the words beside it. */
export interface Mention { path: string; at?: number; caption?: string }

/** One row of the card: the file as the server knows it, and its title in words. */
export interface ShownResult { path: string; info: FileInfo; title: string; at?: number }

/** Most opened files remembered per chat. */
const OPENED_MAX = 50;

/** The words of the path's own line, else of the nearest line above that has any. */
function captionAt(lines: readonly string[], at: number): string | undefined {
  for (let i = at; i >= 0; i--) {
    const found = lineWords(lines[i]!);
    if (found) return found;
  }
  return undefined;
}

type Reply = Pick<ChatMessage, "role" | "text" | "at">;
/** Each message's files, so a finished one is parsed once however often the chat draws. */
const parsed = new WeakMap<Reply, { text: string; mentions: Mention[] }>();

function mentionsOf(m: Reply): Mention[] {
  const had = parsed.get(m);
  if (had?.text === m.text) return had.mentions;
  const parts = splitPaths(m.text);
  const lines = parts.map((p) => (p.kind === "text" ? p.text : "")).join("").split("\n");
  let line = 0;
  const mentions = parts.flatMap((p, n) => {
    if (p.kind === "text") line += p.text.split("\n").length - 1;
    if (p.kind !== "path" || !isResultFile(p.path)) return [];
    const prev = parts[n - 1];
    const caption = (prev?.kind === "text" ? captionBefore(prev.text) : undefined) ?? (MEDIA.test(p.path) ? captionAt(lines, line) : undefined);
    return [{ path: p.path, ...(m.at ? { at: m.at } : {}), ...(caption ? { caption } : {}) }];
  });
  parsed.set(m, { text: m.text, mentions });
  return mentions;
}

/** The files the replies name, newest first, each once; found the way the reply itself links them. `messages` are oldest first. */
export function replyMentions(messages: readonly Reply[]): Mention[] {
  const out = new Map<string, Mention>();
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role !== "assistant") continue;
    for (const found of mentionsOf(m)) if (!out.has(found.path)) out.set(found.path, found);
  }
  return [...out.values()];
}

/** Where the files he opened from a chat are kept. Under `ui:`: nothing reads it again, so it is never late. */
export const openedName = (chat: string): string => heldName("ui:results.opened", chat);

/** A kept list; empty when nothing is kept or the kept value is no list. */
export const keptList = <T,>(data: unknown): T[] | undefined => (Array.isArray(data) ? (data as T[]) : undefined);

/** He opened `path` from the chat: it counts as shown. */
export function noteOpened(chat: string, path: string, at = Date.now()): void {
  if (!isResultFile(path)) return;
  const name = openedName(chat);
  const had = keptList<Mention>(peek(heldKey(name))?.data) ?? [];
  hold(name, [{ path, at }, ...had.filter((m) => m.path !== path)].slice(0, OPENED_MAX));
}

/** How a file opens from each place: from the conversation it counts as shown, from the Results card it stays where it is listed. */
export function openers(chat: string, open: ((path: string) => void) | undefined) {
  return { conversation: open && ((path: string) => { noteOpened(chat, path); open(path); }), card: open };
}

/** Replies and opened files as one list, newest first; a path both name keeps the reply's words. */
export function withOpened(replies: readonly Mention[], opened: readonly Mention[]): Mention[] {
  const named = new Set(replies.map((m) => m.path));
  return [...replies, ...opened.filter((m) => !named.has(m.path))].sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" };
const plainText = (s: string): string => s.replace(/<[^>]*>/g, "").replace(/&(amp|lt|gt|quot|#39);/g, (_, e: string) => ENTITIES[e]!).replace(/\s+/g, " ").trim();

/** A document's own title from its first bytes: an HTML `<title>` or first heading, a Markdown first heading. */
export function documentTitle(path: string, head: string): string | null {
  if (/\.html?$/i.test(path)) {
    const found = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1] ?? /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(head)?.[1];
    return (found && plainText(found)) || null;
  }
  if (!/\.md$/i.test(path)) return null;
  const body = head.replace(/^---\n[\s\S]*?\n---\n/, "").replace(/^```[\s\S]*?^```/gm, "");
  const found = /^#{1,3}[ \t]+(.+?)[ \t#]*$/m.exec(body)?.[1];
  return (found && found.replace(/\[([^\]]*)\]\([^)]*\)|[*_`]/g, "$1").trim()) || null;
}

/**
 * The new list: what was looked up now, in mention order, then what was held from parts of the chat that are not loaded.
 * `found`: null for a path that no longer exists, undefined when the check failed (the held row stays).
 */
export function mergeShown(mentions: readonly Mention[], found: ReadonlyMap<string, ShownResult | null>, held: readonly ShownResult[]): ShownResult[] {
  const named = new Set(mentions.map((m) => m.path));
  const before = new Map(held.map((r) => [r.path, r]));
  const rows = [
    ...mentions.map((m) => { const now = found.get(m.path); return now === undefined ? before.get(m.path) : now; }),
    ...held.filter((r) => !named.has(r.path)),
  ];
  const seen = new Set<string>();
  return rows.filter((r): r is ShownResult => !!r && !seen.has(r.info.real) && !!seen.add(r.info.real));
}
