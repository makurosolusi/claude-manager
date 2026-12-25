import type { Database } from "bun:sqlite";
import { MANUAL_SQL } from "../db/sessions.archive.repository.ts";
import { safeExists } from "../host/fs.safe.ts";
import { loadState } from "../host/host.state.ts";
import type { ManagerRecord } from "../host/manager.record.ts";
import { projectLabel } from "../host/session.name.ts";
import { isSafeSessionId } from "../managers/transcript.read.ts";
import { timeOf, type Found } from "../search/search.index.ts";
import { fold, lastSentence, lineOf } from "../search/search.line.ts";
import type { MinePage } from "../search/search.said.ts";
import { askChats } from "../search/search.service.ts";
import { stripPointing } from "../tasks/pointing.line.ts";
import { SEARCH_LIMIT_DEFAULT, SEARCH_LIMIT_MAX, SEARCH_MAX_CHARS, searchWords, type ChatHit, type ChatLast, type ChatSearchPage } from "../search/search.types.ts";
import type { ApiModule } from "./api.routes.ts";
import { sayingTitles } from "./chat.title.facts.ts";
import { maskPaths, maskTitle, pathOfId, privatePath } from "./privacy.state.ts";
import { refuseAgent } from "./terminal.api.ts";
import { chatTitle, FIRST_PROMPT_SQL, rootParam } from "./workspace.api.ts";
import { errorResponse, fail } from "./workspace.http.ts";
import { checkRead } from "./write.guard.ts";

// GET /api/search: what was said in the chats, of every project or of one (`root`). GET /api/search/last: the last sentence of one chat.
// GET /api/search/mine: the owner's own messages of one chat. The transcripts' own rule: the owner's page and his paired devices, never an agent. Plain text only; privacy mode masks it.

const BASE = "/api/search";
const LAST = `${BASE}/last`;
const MINE = `${BASE}/mine`;
export const MINE_PAGE = 50;
const BAD_REQUEST = 400;
const NOT_ALLOWED = 405;
/** Messages looked at per result asked for: a chat shows at most PER_CHAT of its own. */
const LOOK = 6;
const PER_CHAT = 2;

const clean = (p: string) => p.replace(/\/+$/, "") || "/";

/** Every chat a manager runs, by its session; none when the host's state cannot be read (the chats then keep their stored titles). */
function managersBySession(): Map<string, ManagerRecord> {
  try {
    return new Map(loadState().managers.flatMap((m) => [[m.id, m], [m.sessionId ?? m.id, m]] as const));
  } catch (err) {
    console.warn(`chat search: titles of open chats left out: ${(err as Error).message}`);
    return new Map();
  }
}

/**
 * The hits of the chats that still exist: one deleted this moment, before the background reading saw it, makes room for the next. Only what
 * would show is looked up, while the hits are written; a transcript nobody can look at now is not called deleted.
 */
async function hitsThere(db: Database, found: readonly Found[], limit: number, words: readonly string[]): Promise<ChatHit[]> {
  const gone = new Set<string>();
  const looked = new Set<string>();
  for (;;) {
    const picked = pick(found, limit, gone);
    const paths = [...new Set(picked.map((f) => f.path))].filter((p) => !looked.has(p));
    const looking = Promise.all(paths.map(safeExists)); // never rejects
    const hits = hitsOf(db, picked, words);
    const there = await looking;
    paths.forEach((p, i) => { looked.add(p); const r = there[i]!; if (r.ok && !r.value) gone.add(p); });
    if (!paths.some((p) => gone.has(p))) return hits;
  }
}

/** The found messages worth showing: not of a `gone` chat, a copied message once, a few per chat. */
function pick(found: readonly Found[], limit: number, gone: ReadonlySet<string>): Found[] {
  const perChat = new Map<string, number>();
  const seen = new Set<string>();
  const out: Found[] = [];
  for (const f of found) {
    if (out.length >= limit) break;
    if (gone.has(f.path) || seen.has(f.message) || (perChat.get(f.session) ?? 0) >= PER_CHAT) continue;
    seen.add(f.message);
    perChat.set(f.session, (perChat.get(f.session) ?? 0) + 1);
    out.push(f);
  }
  return out;
}

function hitsOf(db: Database, found: readonly Found[], words: readonly string[]): ChatHit[] {
  const ids = JSON.stringify([...new Set(found.map((f) => f.session))]);
  const rows = db.query<{ id: string; title: string | null; main_agent: string | null; first: string | null; archived: number }, [string]>(
    `SELECT s.id, s.title, s.main_agent, ${FIRST_PROMPT_SQL} AS first, ${MANUAL_SQL("s")} AS archived FROM sessions s WHERE s.id IN (SELECT value FROM json_each(?))`).all(ids);
  const known = new Map(rows.map((r) => [r.id, r]));
  const open = managersBySession();
  const titles = new Map(found.map((f) => {
    const m = open.get(f.session);
    return [f.session, m?.name ?? m?.title ?? chatTitle(known.get(f.session) ?? { title: null, main_agent: null, first: null }, f.cwd ?? "")] as const;
  }));
  const better = sayingTitles(db, [...titles].filter(([id]) => !open.get(id)?.name).map(([id, title]) => ({ id, title })));
  return found.map((f) => {
    const cwd = f.cwd ?? "";
    return {
      session: f.session, chat: open.get(f.session)?.id ?? f.session, message: f.message, near: f.near, role: f.role, at: timeOf(f), archived: known.get(f.session)?.archived === 1,
      title: maskTitle(better.get(f.session) ?? titles.get(f.session)!)!, root: privatePath(cwd), project: projectLabel(cwd), ...lineOf(maskPaths(f.text), words),
    };
  });
}

async function search(db: Database, url: URL): Promise<Response> {
  const q = (url.searchParams.get("q") ?? "").slice(0, SEARCH_MAX_CHARS);
  const asked = Number(url.searchParams.get("limit") ?? SEARCH_LIMIT_DEFAULT);
  if (!Number.isInteger(asked) || asked < 1 || asked > SEARCH_LIMIT_MAX) return fail(BAD_REQUEST, `limit: use 1-${SEARCH_LIMIT_MAX}`);
  const root = url.searchParams.get("root");
  const folders = root ? [...new Set([rootParam(db, url), pathOfId(root)])] : undefined; // the real folder, and the path as Claude recorded it
  const got = askChats((ix) => ({ found: ix.find(q, asked * LOOK, folders), complete: ix.complete }));
  const page: ChatSearchPage = { hits: got ? await hitsThere(db, got.found, asked, searchWords(q)) : [], state: got?.complete ? "ready" : "reading" };
  return Response.json(page);
}

function last(url: URL): Response {
  const id = url.searchParams.get("session") ?? "";
  if (!isSafeSessionId(id)) return fail(BAD_REQUEST, "invalid session id");
  const got = askChats((ix) => ix.last(id));
  const body: ChatLast = { last: got && { role: got.role, line: maskPaths(lastSentence(got.text)), at: new Date(got.ts).toISOString() } };
  return Response.json(body);
}

/** `q` narrows to messages holding each of its parts, looked for in the words as shown (masked), so it reveals nothing hidden. */
function mine(url: URL): Response {
  const id = url.searchParams.get("session") ?? "";
  if (!isSafeSessionId(id)) return fail(BAD_REQUEST, "invalid session id");
  const asked = url.searchParams.get("before");
  const before = asked === null ? null : Number(asked);
  if (before !== null && (!Number.isSafeInteger(before) || before < 1)) return fail(BAD_REQUEST, "before: use the value of the page before");
  const terms = (url.searchParams.get("q") ?? "").slice(0, SEARCH_MAX_CHARS).split(/\s+/).filter(Boolean).map(fold);
  const show = (text: string): string | null => {
    const shown = maskPaths(stripPointing(text));
    const folded = fold(shown);
    return shown && terms.every((t) => folded.includes(t)) ? shown : null;
  };
  const got = askChats((ix) => ({ rows: ix.mine(id, before, MINE_PAGE + 1, show), complete: ix.complete }));
  const rows = got?.rows ?? [];
  const page: MinePage = {
    messages: rows.slice(0, MINE_PAGE).map((r) => ({ id: r.message, at: timeOf(r), line: lineOf(r.line, terms).line })),
    before: rows.length > MINE_PAGE ? rows[MINE_PAGE - 1]!.id : null,
    state: got?.complete ? "ready" : "reading",
  };
  return Response.json(page);
}

export const searchModule: ApiModule = {
  matches: (p) => [BASE, LAST, MINE].includes(clean(p)),
  isWrite: () => false,
  async read(db, url, req, session) {
    const refused = refuseAgent(req) ?? checkRead(req, session);
    if (refused) return refused;
    try {
      const path = clean(url.pathname);
      return path === LAST ? last(url) : path === MINE ? mine(url) : await search(db, url);
    } catch (err) {
      return errorResponse(err, `GET ${clean(url.pathname)}`);
    }
  },
  write: async () => fail(NOT_ALLOWED, "method not allowed"),
};
