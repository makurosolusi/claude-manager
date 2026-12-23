// Search in what was said in the chats: shapes shared by the server and the page. No node imports.

/** Shorter words find half of everything; a query of only such words finds nothing. */
export const SEARCH_MIN_CHARS = 2;
export const SEARCH_MAX_CHARS = 200;
/** Every word typed that is long enough to look for. */
export const searchWords = (q: string): string[] => (q.match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length >= SEARCH_MIN_CHARS);
export const SEARCH_LIMIT_DEFAULT = 8;
export const SEARCH_LIMIT_MAX = 50;

/** One message that matches. `line` is plain text; `marks` are the matching words in it, as [start, end). */
export interface ChatHit {
  session: string;
  /** What `#/workspace?chat=` opens: the manager that runs it, else the session (to be reopened). */
  chat: string;
  /** The message, and the owner's message it belongs to (itself, or the one it answers): the chat has an anchor for that one. */
  message: string;
  near: string | null;
  role: "user" | "assistant";
  title: string;
  /** The project as GET /api/workspace/roots names it, and its folder name. */
  root: string;
  project: string;
  at: string;
  line: string;
  marks: [number, number][];
  archived: boolean;
}

/** `reading`: not every chat was read yet, so a missing hit is no proof. */
export interface ChatSearchPage { hits: ChatHit[]; state: "ready" | "reading" }

/** The last thing said in a chat, one short plain line; null when nothing is known of it. */
export interface ChatLast { last: { role: ChatHit["role"]; line: string; at: string } | null }
